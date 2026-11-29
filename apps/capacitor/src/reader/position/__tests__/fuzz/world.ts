import type {
	PositionWriteInput,
	PositionWriteOutcome,
} from "../../../../pages/reader/position-write";
import type { SaveSource } from "../../../../test-hooks/reader";
import { deferredWhileBusy } from "../../../shell/device-deferral";
import { createExternalFollow } from "../../../shell/external-follow";
import { createVoiceBridge } from "../../../shell/playback-bridges";
import { createRsvpBridge } from "../../../shell/rsvp-bridge";
import { createPositionController, type PositionController } from "../../controller";
import { createSaveWriter, type SaveWriter } from "../../save-writer";
import type { PositionView } from "../../types";
import { type Kept, type Move, PositionModel } from "./model";
import type { Book, Op, Step } from "./steps";
import { shownToast } from "./toast-mock";

const drain = () => new Promise<void>((resolve) => setImmediate(resolve));

function virtualClock(start = 10_000) {
	let t = start;
	let seq = 0;
	const timers: { at: number; seq: number; run: () => void }[] = [];
	const schedule = (run: () => void, ms: number) => {
		const timer = { at: t + Math.max(0, ms), seq: seq++, run };
		timers.push(timer);
		return () => {
			const i = timers.indexOf(timer);
			if (i >= 0) timers.splice(i, 1);
		};
	};
	const nextDue = () => {
		let best = -1;
		for (let i = 0; i < timers.length; i++) {
			const timer = timers[i];
			if (
				best < 0 ||
				timer.at < timers[best].at ||
				(timer.at === timers[best].at && timer.seq < timers[best].seq)
			)
				best = i;
		}
		return best;
	};
	return {
		now: () => t,
		schedule,
		async advance(ms: number) {
			const until = t + ms;
			for (;;) {
				const i = nextDue();
				if (i < 0 || timers[i].at > until) break;
				const [timer] = timers.splice(i, 1);
				t = Math.max(t, timer.at);
				timer.run();
				await drain();
			}
			t = until;
		},
	};
}

type PendingWrite = {
	input: PositionWriteInput;
	stamp: number;
	settle(o: PositionWriteOutcome): void;
};

/**
 * The reader's position stack in node: the real controller, save writer, external follow with its
 * deferrals, RSVP and voice bridges, over a fake view whose geometry stands in for the layout.
 */
export async function runWorld(
	book: Book,
	steps: readonly Step[],
	trace?: (line: string) => void,
	seen?: Map<string, number>,
): Promise<string | null> {
	const note = (what: string) => seen?.set(what, (seen.get(what) ?? 0) + 1);
	const clock = virtualClock();
	shownToast.current = null;
	shownToast.now = clock.now;
	const pending: PendingWrite[] = [];
	let db = { word: book.start, rev: 1000 };
	let replacedRev = db.rev;
	let noticedRev = db.rev;
	// Revisions ride the clock, as the DB's do, so a save read after a row stamps above it.
	let lastStamp = 0;
	const freshRev = () => Math.max(clock.now(), db.rev + 1, lastStamp + 1);
	let seekMode: "aim" | "reaim" = "aim";
	const withMode = <T>(mode: "aim" | "reaim", run: () => T): T => {
		const was = seekMode;
		seekMode = mode;
		try {
			return run();
		} finally {
			seekMode = was;
		}
	};

	const H = 800;
	const geo = {
		top: 0,
		height: H,
		lineHeight: book.lineHeight,
		pageWords: book.pageWords,
		page: 0,
	};
	const lines = () => Math.ceil(book.words / book.perLine);
	const yOf = (word: number) => Math.floor(word / book.perLine) * geo.lineHeight;
	const maxTop = () => Math.max(0, lines() * geo.lineHeight - geo.height);
	const clampTop = (top: number) => Math.min(Math.max(0, top), maxTop());
	let attached = false;
	// A small foreign scroll may leave the kept word off screen (E1): only these steps must bring it back.
	let placed = false;
	let shown = true;
	let ownTop: number | null = null;
	let seeks = 0;
	let restedTop: number | null = null;
	let cancelOwn: (() => void) | null = null;
	const isOwn = () => ownTop !== null && Math.abs(geo.top - ownTop) < 1;

	const scrollGround = {
		sample(): Kept {
			const line = Math.ceil(geo.top / geo.lineHeight);
			const word = Math.min(line * book.perLine, book.words - 1);
			return { word, offsetPx: line * geo.lineHeight - geo.top };
		},
		offsetOf: (word: number) => yOf(word) - geo.top,
		atEnd: () => geo.top >= maxTop() - 0.5,
	};
	const pageOf = (word: number) => Math.floor(word / geo.pageWords);
	const pageGround = {
		sample: (): Kept => ({ word: Math.min(geo.page * geo.pageWords, book.words - 1), offsetPx: 0 }),
		offsetOf: (word: number) => (pageOf(word) === geo.page ? 0 : null),
		atEnd: () => false,
	};
	const ground = book.kind === "scroll" ? scrollGround : pageGround;
	const lastPage = () => pageOf(book.words - 1);

	let model!: PositionModel;
	const view: PositionView = {
		sample: () => ground.sample(),
		offsetOf: (word) => ground.offsetOf(word),
		height: () => geo.height,
		atEnd: () => ground.atEnd(),
		seek(kept) {
			seeks++;
			if (book.kind === "pages") {
				geo.page = Math.min(pageOf(kept.word), lastPage());
				return null;
			}
			// As scroll-layout's offsetInView: an offset kept for a taller view would hide the word, so it goes to the top.
			const fits = kept.offsetPx > -geo.lineHeight && kept.offsetPx + geo.lineHeight <= geo.height;
			const target = clampTop(yOf(kept.word) - (fits ? kept.offsetPx : 0));
			if (Math.abs(target - geo.top) < 0.5) {
				model.sought();
				return null;
			}
			geo.top = target;
			model.sought();
			ownTop = target;
			cancelOwn?.();
			cancelOwn = clock.schedule(() => {
				cancelOwn = null;
				onScroll();
				onScrollEnd();
			}, 16);
			if (seekMode === "aim") model.aimed(target);
			else model.reaimed(target);
			return target;
		},
	};

	const moves: Move[] = [];
	const saves: { word: number; source: SaveSource }[] = [];
	const realWriter = createSaveWriter({
		bookId: "fuzz",
		seriesId: null,
		contentRev: 1,
		baseRev: db.rev,
		persistedWord: book.start,
		write(input) {
			const stamp = Math.max(input.readStamp ?? input.baseRev + 1, input.baseRev + 1);
			let resolve!: (o: PositionWriteOutcome) => void;
			const outcome = new Promise<PositionWriteOutcome>((r) => {
				resolve = r;
			});
			lastStamp = Math.max(lastStamp, stamp);
			pending.push({ input, stamp, settle: resolve });
			return { stamp, outcome };
		},
		stampAt: (readAt, baseRev) => Math.max(readAt, baseRev + 1),
		now: clock.now,
		schedule: clock.schedule,
		onWritten(word, source, over) {
			follow.written(word, source, over);
			// The DB's own record of what the write replaced, so a wrong `over` from the writer shows.
			model.written(word, replacedRev, source);
		},
		onStale(row) {
			note("stale save");
			// A row the reader already saw comes back here when a save hits it: what they chose since stands.
			if (row && row.updatedAt > model.seenRev && row.updatedAt > noticedRev)
				model.expectedDb = row.wordPosition;
			if (row) noticedRev = Math.max(noticedRev, row.updatedAt);
			if (row) model.consider({ word: row.wordPosition, rev: row.updatedAt, isInDb: true });
			follow.consider(row, true);
		},
		handOff: () => {},
		keepQueued: () => {},
	});
	const writer: SaveWriter = {
		...realWriter,
		save(word, source, read) {
			saves.push({ word, source });
			realWriter.save(word, source, read);
		},
	};
	const controller = createPositionController({
		word: book.start,
		wordCount: book.words,
		writer,
		now: clock.now,
		afterInputFrames: (done) => void clock.schedule(done, 48),
		detectSkims: false,
		schedule: clock.schedule,
	});
	controller.subscribe((word, source) => {
		moves.push({ word, source });
		note(`move ${source}`);
	});
	const asAim =
		<A extends unknown[], R>(run: (...args: A) => R) =>
		(...args: A) =>
			withMode("aim", () => run(...args));
	const followed: PositionController = {
		...controller,
		adopt: asAim(controller.adopt),
		navigate: asAim(controller.navigate),
		jump: asAim(controller.jump),
	};
	const stamps = {
		isFromElsewhereOnDevice: () => false,
		isOthers: () => true,
		lastWord: () => null,
	};
	const followNow = createExternalFollow({
		wordCount: book.words,
		seenRev: db.rev,
		durableWord: book.start,
		controller: followed,
		writer,
		isShown: () => shown,
		stamps,
		now: clock.now,
	});
	const follow = deferredWhileBusy(followed, followNow, () => false, stamps);

	const screen = {
		word: 0,
		playing: false,
		show(word: number) {
			screen.word = word;
			screen.playing = false;
			// RSVP's pause reports its word back, as RsvpView does.
			rsvp.report(word, false);
		},
		isPlaying: () => screen.playing,
	};
	const rsvp = createRsvpBridge(controller, () => false, screen);
	const tts = { cursor: 0, status: "off" as "off" | "playing" | "paused", pausedAt: 0 };
	const voice = createVoiceBridge(
		controller,
		(word) => (tts.cursor = word),
		() => true,
	);

	model = new PositionModel(
		{
			now: clock.now,
			wordCount: book.words,
			sample: () => ground.sample(),
			offsetOf: (word) => ground.offsetOf(word),
			height: () => geo.height,
			atEnd: () => ground.atEnd(),
			isAttached: () => attached,
			isShown: () => shown,
			rsvpPlaying: () => screen.playing,
			moveVoice: () => {},
			schedule: clock.schedule,
		},
		book.start,
		db.rev,
	);

	function onScroll() {
		if (!attached) return;
		if (isOwn()) {
			restedTop = null;
			return;
		}
		ownTop = null;
		cancelOwn?.();
		cancelOwn = null;
		if (geo.top === restedTop) return;
		restedTop = null;
		model.scroll();
		withMode("reaim", () => controller.scroll());
	}
	function onScrollEnd() {
		if (!attached) return;
		const own = isOwn();
		ownTop = null;
		if (own) {
			model.rested();
			controller.rested();
			return;
		}
		restedTop = geo.top;
		model.scrollEnd(geo.top);
		withMode("reaim", () => controller.scrollEnd(geo.top));
	}
	const user = {
		pressed: false,
		scrolledSincePress: false,
		cancelEnd: null as (() => void) | null,
	};
	// The input lands after the settle it closes: the moves that settle sets off come first.
	const inputAfterSettle = () => model.applyPending();
	const scrollBy = (px: number) => {
		const to = clampTop(geo.top + px);
		if (Math.abs(to - geo.top) < 0.5) return false;
		geo.top = to;
		onScroll();
		return true;
	};
	const endLater = (ms: number) => {
		user.cancelEnd?.();
		user.cancelEnd = clock.schedule(() => {
			user.cancelEnd = null;
			onScrollEnd();
		}, ms);
	};
	const relayoutNow = () => {
		model.relayout();
		withMode("reaim", () => controller.relayout());
	};
	const attach = () => {
		model.attach();
		attached = true;
		shown = true;
		restedTop = null;
		return controller.attach(view);
	};
	let detach = attach();

	// RSVP covers the text: no finger, wheel or key reaches it.
	const touchable = () => attached && !rsvp.isOn();
	const wordAt = (a: number) => Math.floor((a / 999) * (book.words - 1));
	const run: Record<Op, (a: number, b: number) => void | Promise<void>> = {
		press() {
			if (!touchable() || user.pressed) return;
			user.pressed = true;
			user.scrolledSincePress = false;
			inputAfterSettle();
			withMode("reaim", () => controller.press());
			model.press();
		},
		drag(a) {
			if (!user.pressed || !touchable()) return;
			if (scrollBy(Math.round((a - 500) * 1.6))) user.scrolledSincePress = true;
		},
		release(_a, b) {
			if (!user.pressed) return;
			user.pressed = false;
			model.release();
			withMode("reaim", () => controller.release());
			// A fling goes on a little before its end.
			if (user.scrolledSincePress) {
				if (b > 600) scrollBy(Math.round((b - 800) * 2));
				endLater(Math.round(b / 5));
			}
		},
		wheel(a, b) {
			if (!touchable()) return;
			inputAfterSettle();
			withMode("reaim", () => controller.wheel());
			model.arm();
			clock.schedule(
				() => {
					if (attached && scrollBy(Math.round((a - 500) * 2))) endLater(80 + Math.round(b / 10));
				},
				16 + Math.round(b / 40),
			);
		},
		key(a) {
			if (!touchable()) return;
			inputAfterSettle();
			withMode("reaim", () => controller.key());
			model.arm();
			clock.schedule(() => {
				if (attached && scrollBy(a < 500 ? -geo.height * 0.9 : geo.height * 0.9)) endLater(120);
			}, 16);
		},
		nudge(a) {
			if (!touchable()) return;
			inputAfterSettle();
			withMode("reaim", () => controller.wheel());
			model.arm();
			clock.schedule(() => {
				if (attached && scrollBy(a < 500 ? -1 - (a % 3) : 1 + (a % 3))) endLater(60);
			}, 16);
		},
		keyAtEnd() {
			if (!touchable() || !ground.atEnd()) return;
			inputAfterSettle();
			withMode("reaim", () => controller.key());
			model.arm();
		},
		foreign(a) {
			if (!attached || user.pressed) return;
			if (scrollBy(Math.round((a - 500) * 3))) {
				// An end the browser sends with no input: the reader's own aim is not this.
				user.cancelEnd?.();
				user.cancelEnd = null;
				onScrollEnd();
			}
		},
		keyboard(_a, b) {
			if (!attached) return;
			geo.height = geo.height === H ? 500 : H;
			if (geo.top > maxTop()) {
				geo.top = maxTop();
				onScroll();
				onScrollEnd();
			}
			clock.schedule(() => attached && relayoutNow(), 30 + Math.round(b / 3));
		},
		relayout(a) {
			if (!attached) return;
			if (book.kind === "scroll") geo.lineHeight = 14 + (a % 17);
			else geo.pageWords = 120 + (a % 280);
			if (book.kind === "pages") geo.page = Math.min(geo.page, lastPage());
			relayoutNow();
			placed = true;
		},
		longHold(a) {
			if (!touchable() || user.pressed) return;
			run.press(0, 0);
			return (async () => {
				await clock.advance(3100);
				if (scrollBy(Math.round((a - 500) * 1.6) || 40)) user.scrolledSincePress = true;
				onScrollEnd();
			})();
		},
		tap(a) {
			if (!touchable() || book.kind !== "scroll") return;
			const first = scrollGround.sample().word;
			const onScreen = Math.max(1, Math.floor(geo.height / geo.lineHeight) - 1);
			const word = Math.min(book.words - 1, first + (a % Math.min(20, onScreen)) * book.perLine);
			model.tap(word);
			controller.tapWord(word);
		},
		wait: (a) => clock.advance(16 + Math.round((a / 999) ** 2 * 3000)),
		navigate(a) {
			model.navigate(wordAt(a), "jump");
			controller.navigate(wordAt(a), "jump");
		},
		jump(a) {
			model.jump(wordAt(a));
			controller.jump(wordAt(a));
		},
		back() {
			placed = model.browse !== null;
			model.back();
			controller.back();
		},
		readHere() {
			model.readFromHere();
			controller.readFromHere();
		},
		jumpAside(a) {
			if (book.kind !== "pages") return;
			if (!model.jumpAside()) return;
			geo.page = Math.min(Math.floor((a / 1000) * (lastPage() + 1)), lastPage());
			controller.jumpAside();
		},
		turn(a, b) {
			if (!touchable() || book.kind !== "pages") return;
			const to = Math.min(Math.max(0, geo.page + (a < 500 ? -1 : 1)), lastPage());
			if (to === geo.page) return;
			geo.page = to;
			const slideMs = b < 400 ? 0 : Math.round(b / 3);
			model.turn(slideMs, pageGround.sample());
			withMode("reaim", () => controller.turn(slideMs));
		},
		rsvpEnter() {
			if (rsvp.isOn() || tts.status !== "off") return;
			model.rsvpEnter();
			withMode("aim", () => rsvp.enter());
			screen.word = controller.word();
			screen.playing = false;
		},
		rsvpTick(a) {
			if (!rsvp.isOn() || !screen.playing) return;
			screen.word = Math.min(book.words - 1, screen.word + 1 + (a % 40));
			model.rsvpReport(screen.word);
			rsvp.report(screen.word, true);
		},
		rsvpToggle(a) {
			if (!rsvp.isOn()) return;
			if (!screen.playing) {
				screen.playing = true;
				return;
			}
			screen.playing = false;
			if (a > 700) screen.word = Math.max(0, screen.word - (a % 30));
			model.rsvpReport(screen.word);
			rsvp.report(screen.word, false);
		},
		rsvpExit() {
			if (!rsvp.isOn()) return;
			// The view's seek back to RSVP's word comes before playback's end decides what waited for it.
			const before = seeks;
			rsvp.exit();
			model.rsvpExit();
			// That seek lands the word the model keeps only now (an adopted one).
			if (seeks !== before) model.sought();
			screen.playing = false;
		},
		voiceStart() {
			if (tts.status !== "off" || rsvp.isOn()) return;
			model.voiceStart();
			voice.starting();
			voice.status("playing", null);
			tts.status = "playing";
			tts.cursor = controller.listenFrom();
		},
		voiceSpoken(a) {
			if (tts.status !== "playing") return;
			tts.cursor = Math.min(book.words - 1, tts.cursor + 1 + (a % 12));
			model.spoken(tts.cursor);
			withMode("reaim", () => voice.spoken(tts.cursor));
		},
		voicePause() {
			if (tts.status !== "playing") return;
			const before = seeks;
			voice.pausing();
			model.voicePause();
			// As on RSVP's exit: a seek to a word adopted at the pause lands the model's new kept word.
			if (seeks !== before) model.sought();
			voice.status("paused", tts.cursor);
			tts.status = "paused";
			tts.pausedAt = model.pos();
		},
		voiceResume() {
			if (tts.status !== "paused") return;
			model.voiceResume();
			const from = voice.status("playing", tts.cursor);
			tts.status = "playing";
			if (from !== null) tts.cursor = from;
		},
		voiceSkip(a) {
			if (tts.status !== "paused") return;
			voice.skipping();
			tts.cursor = Math.min(book.words - 1, tts.cursor + 5 + (a % 30));
			if (!model.browse && model.pos() === tts.pausedAt) {
				model.navigate(tts.cursor, "read-aloud");
				tts.pausedAt = tts.cursor;
			}
			withMode("aim", () => voice.spoken(tts.cursor));
		},
		voiceStop() {
			if (tts.status === "off") return;
			model.voiceStop();
			voice.status("off", tts.cursor);
			tts.status = "off";
		},
		pull(a) {
			const row = { wordPosition: wordAt(a), updatedAt: freshRev() };
			db = { word: row.wordPosition, rev: row.updatedAt };
			noticedRev = row.updatedAt;
			model.expectedDb = row.wordPosition;
			model.orOwnPosition = false;
			model.consider({ word: row.wordPosition, rev: row.updatedAt, isInDb: true });
			follow.consider(row, true);
		},
		/**
		 * A row a pull left out of the DB, whose own row is newer. With `a >= 500` it comes between the
		 * write in flight reaching the DB and its outcome reaching the writer, which then lands.
		 */
		skipped(a, b) {
			const call =
				a >= 500 && pending[0] && db.rev <= pending[0].input.baseRev ? pending.shift() : null;
			const over = db.rev;
			if (call) db = { word: call.input.word, rev: call.stamp };
			const low = model.seenRev + 1;
			const high = db.rev - 1;
			if (high >= low) {
				note(call ? "skipped row, write in flight" : "skipped row");
				const row = {
					wordPosition: wordAt(b),
					updatedAt: low + Math.floor(((a % 500) / 499) * (high - low)),
				};
				model.consider({ word: row.wordPosition, rev: row.updatedAt, isInDb: false });
				follow.consider(row, false);
			}
			if (!call) return;
			replacedRev = over;
			call.settle({ kind: "written" });
		},
		device(a) {
			const word = wordAt(a);
			const rev = freshRev();
			db = { word, rev };
			noticedRev = rev;
			model.deviceSeen(word, rev);
			follow.device(word, rev);
		},
		land(a, b) {
			const call = pending.shift();
			if (!call) return;
			if (a < 850) return landInDb(call);
			if (a < 950) return call.settle({ kind: "failed" });
			// Another device wrote first.
			db = { word: wordAt(b), rev: freshRev() };
			landInDb(call);
		},
		toastClick() {
			const live = liveToast();
			shownToast.current = null;
			model.toastClick();
			live?.onClick();
		},
		leave() {
			if (!attached) return;
			model.letGo();
			user.pressed = false;
			user.cancelEnd?.();
			user.cancelEnd = null;
			detach();
			attached = false;
			shown = false;
			model.flush();
			void controller.flush();
		},
		remount() {
			if (attached) return;
			user.pressed = false;
			user.cancelEnd?.();
			user.cancelEnd = null;
			geo.top = 0;
			detach = withMode("aim", attach);
			placed = true;
		},
		flush() {
			model.flush();
			void controller.flush();
		},
	};

	/** The DB's rule: a write lands only while the row is no newer than what it built on. */
	function landInDb(call: PendingWrite) {
		if (db.rev > call.input.baseRev) {
			call.settle({ kind: "stale", row: { wordPosition: db.word, updatedAt: db.rev } });
			return;
		}
		replacedRev = db.rev;
		db = { word: call.input.word, rev: call.stamp };
		call.settle({ kind: "written" });
	}

	const liveToast = () => {
		const shown = shownToast.current;
		return shown && shown.until > clock.now() ? shown : null;
	};
	const label = (i: number) => `step ${i} (${steps[i].op} ${steps[i].a} ${steps[i].b})`;
	/** After a step that placed the view, at rest, the reader's word is on screen; returns what is shown instead. */
	const shownElsewhere = (): number | null => {
		const quiet =
			placed &&
			attached &&
			!user.pressed &&
			model.owner.kind === "view" &&
			model.browse === null &&
			!controller.inGesture() &&
			!controller.isSettling();
		if (!quiet) return null;
		const { word, offsetPx } = model.shown ?? model.kept;
		if (book.kind === "pages") return geo.page === pageOf(word) ? null : ground.sample().word;
		const y = yOf(word) - geo.top;
		// A view that shrank under the word (a keyboard) may cover the line the rule keeps it on.
		const onScreen = (y > -geo.lineHeight && y < geo.height) || Math.abs(y - offsetPx) < 1;
		return onScreen ? null : ground.sample().word;
	};
	const check = (i: number, before: number, modelMoves: Move[]): string | null => {
		const fmt = (list: Move[]) => list.map((m) => `${m.word}:${m.source}`).join(",") || "none";
		if (fmt(moves) !== fmt(modelMoves))
			return `${label(i)}: moves ${fmt(moves)}, the rule moves ${fmt(modelMoves)}`;
		const legit = new Set([before, ...modelMoves.map((m) => m.word)]);
		const stray = saves.find((save) => !legit.has(save.word));
		if (stray) return `${label(i)}: saved ${stray.word} (${stray.source}), never the position`;
		if (controller.word() !== model.pos())
			return `${label(i)}: position ${controller.word()}, the reader chose ${model.pos()}`;
		if ((controller.browseAnchor() !== null) !== (model.browse !== null))
			return `${label(i)}: browsing ${controller.browseAnchor() !== null}, the rule ${model.browse !== null}`;
		if (controller.playback() !== model.playback())
			return `${label(i)}: playback ${controller.playback()}, the rule ${model.playback()}`;
		const hidden = shownElsewhere();
		if (hidden !== null)
			return `${label(i)}: the screen shows ${hidden}, the rule shows ${(model.shown ?? model.kept).word}`;
		const toast = liveToast()?.label ?? null;
		if (toast) note(`toast ${toast}`);
		if (toast !== (model.liveToast()?.label ?? null))
			return `${label(i)}: toast ${toast}, the rule ${model.liveToast()?.label ?? null}`;
		return null;
	};

	try {
		for (let i = 0; i < steps.length; i++) {
			const before = controller.word();
			moves.length = 0;
			saves.length = 0;
			model.moves = [];
			placed = false;
			await run[steps[i].op](steps[i].a, steps[i].b);
			await drain();
			trace?.(
				`${label(i)} t=${clock.now()} top=${geo.top} moves=${JSON.stringify(moves)} rule=${JSON.stringify(model.moves)} saves=${JSON.stringify(saves)} pos=${controller.word()}/${model.pos()} db=${db.word} expect=${model.expectedDb} toast=${liveToast()?.label ?? "-"}/${model.liveToast()?.label ?? "-"} pull=${JSON.stringify(model.pull)} durable=${model.durable} seen=${model.seenRev} device=${JSON.stringify(model.device)} owner=${model.owner.kind}`,
			);
			const failure = check(i, before, model.moves);
			if (failure) return failure;
		}
		// Leaving: every write lands, and the DB holds what the reader last chose.
		const before = controller.word();
		moves.length = 0;
		saves.length = 0;
		model.moves = [];
		placed = false;
		model.flush();
		const flushed = controller.flush();
		for (let round = 0; round < 50 && pending.length + 1 > 0; round++) {
			for (const call of pending.splice(0)) landInDb(call);
			await drain();
			await clock.advance(500);
			if (pending.length === 0 && round > 2) break;
		}
		await flushed;
		trace?.(
			`leaving moves=${JSON.stringify(moves)} rule=${JSON.stringify(model.moves)} saves=${JSON.stringify(saves)} db=${db.word}`,
		);
		const failure = check(steps.length - 1, before, model.moves);
		if (failure) return `on leaving, ${failure}`;
		if (db.word !== model.expectedDb && !(model.orOwnPosition && db.word === model.pos()))
			return `on leaving: the DB holds ${db.word}, the reader last chose ${model.expectedDb}`;
		return null;
	} catch (error) {
		return `threw: ${error instanceof Error ? error.stack : String(error)}`;
	} finally {
		const disposed = controller.dispose();
		for (let round = 0; round < 20; round++) {
			for (const call of pending.splice(0)) call.settle({ kind: "written" });
			await clock.advance(1000);
		}
		await disposed;
	}
}
