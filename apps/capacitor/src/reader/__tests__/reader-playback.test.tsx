import { serializeBookMarkup, textOffset, WordIndex } from "@lesefluss/core";
import type React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, flush, type Rendered, render } from "../../test/render";
import { block, markupOf } from "../dom/__tests__/fixture";

type Report = (word: number, isPlaying: boolean) => void;
type ReadAloudOptions = {
	getStartWord(): number;
	onBeforeStart(): void;
	onWord(word: number): void;
};

const db = vi.hoisted(() => ({
	updateBook: vi.fn(),
	markBookFinished: vi.fn(async () => true),
	markBookNotFinished: vi.fn(async () => {}),
	getBook: vi.fn(),
	getBookContent: vi.fn(),
	loadBookWordIndex: vi.fn(),
	getSettings: vi.fn(),
	getBookImageData: vi.fn(),
	getBookImages: vi.fn(async () => []),
	setMissingWordCount: vi.fn(async () => {}),
	getHighlights: vi.fn(async () => []),
	writeReaderPosition: vi.fn(async () => ({ isWritten: true })),
	getBookmarksByBook: vi.fn(async () => []),
	addBookmark: vi.fn(async () => {}),
	parseChapters: (raw: string | null) => (raw ? JSON.parse(raw) : []),
	parseLinkRanges: (raw: string | null) => (raw ? JSON.parse(raw) : []),
	parseImageAnchors: (raw: string | null) => (raw ? JSON.parse(raw) : []),
}));
const appearance = vi.hoisted(() => ({
	font: { value: "sans", label: "Sans", name: "Sans", stack: "sans-serif" },
	fontChoices: [],
	paginationStyle: "scroll" as "scroll" | "page",
	pageTurnAnimation: false,
	fontSize: 18,
	margin: 16,
	setPaginationStyle: vi.fn(),
	adjustFontSize: vi.fn(),
	volumeKeys: { enabled: false, invert: false },
	readingRuler: { isOn: true, lines: 2 },
}));
/** The reading ruler's last inputs, as the shell sets them. */
const ruler = vi.hoisted(() => ({
	lines: undefined as number | null | undefined,
	reading: undefined as number | undefined,
	spoken: undefined as number | null | undefined,
}));
/** RsvpView as the engine drives it: it reports a word only on its cadence, a pause or its unmount. */
const rsvpView = vi.hoisted(() => ({
	renders: 0,
	initialWord: -1,
	shown: 0,
	report: null as Report | null,
	lookup: null as ((word: string) => void) | null,
	wordIndex: undefined as unknown,
	calls: [] as string[],
	audio: null as { onTogglePlay(): void } | null,
}));
const readAloud = vi.hoisted(() => ({
	options: null as ReadAloudOptions | null,
	stopped: 0,
	startWord: -1,
	skips: [] as number[],
	sleepTimer: null as unknown,
}));
const updateSetting = vi.hoisted(() => vi.fn());
const repairMissingImages = vi.hoisted(() => vi.fn(async () => {}));
/** `renders`: each render of the reader's frame, which calls the sitting's hook once. */
const sittingIsReading = vi.hoisted(() => ({ last: null as boolean | null, renders: 0 }));

vi.mock("@/contexts/sync-context-value", () => ({ useSyncContext: () => ({ isLoggedIn: false }) }));
vi.mock("@/contexts/theme-context", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useTheme: () => ({ theme: "light", customThemes: [], systemThemes: [] }),
}));
vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({
		title,
		right,
		columnWidth,
	}: {
		title: string;
		right?: React.ReactNode;
		columnWidth?: string;
	}) => (
		<header data-column={columnWidth}>
			<h1>{title}</h1>
			{right}
		</header>
	),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRouter: () => ({ navigate: vi.fn() }),
}));
vi.mock("@/services/db/queries", () => ({ queries: db }));
vi.mock("@/contexts/book-sync-context", () => ({
	useBookSync: () => ({
		pushPosition: vi.fn(async () => {}),
		onDevicePositionUpdate: () => () => {},
	}),
}));
vi.mock("@/pages/reader/reader-font", () => ({ loadReaderFont: async () => {} }));
vi.mock("@/hooks/use-appearance-settings", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useAppearanceSettings: () => appearance,
}));
vi.mock("../overlays/reading-ruler", async (importOriginal) => {
	const real = await importOriginal<typeof import("../overlays/reading-ruler")>();
	return {
		createReadingRuler(...args: Parameters<typeof real.createReadingRuler>) {
			const band = real.createReadingRuler(...args);
			return {
				...band,
				setLines(lines: number | null) {
					ruler.lines = lines;
					band.setLines(lines);
				},
				setReading(word: number) {
					ruler.reading = word;
					band.setReading(word);
				},
				setSpoken(word: number | null) {
					ruler.spoken = word;
					band.setSpoken(word);
				},
			};
		},
	};
});
vi.mock("@/services/book-upgrade/repair-images", () => ({ repairMissingImages }));
vi.mock("@/hooks/use-auto-save-settings", () => ({
	useAutoSaveSettings: () => ({ updateSetting }),
}));
vi.mock("@/services/tts", () => ({
	IS_READ_ALOUD_SUPPORTED: true,
	HAS_SYSTEM_VOICE_SETTINGS: false,
}));
vi.mock("@/services/tts/voices", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/services/tts/voices")>()),
	speechFor: () => ({ wpm: 180, voice: null }),
}));
vi.mock("@/pages/reader/rsvp-view", async () => {
	const React = await import("react");
	type Props = {
		initialWord: number;
		onPositionChange: Report;
		onLookup(word: string): void;
		bookWordIndex?: unknown;
		audio: { onTogglePlay(): void } | null;
	};
	const Fake = React.forwardRef<unknown, Props>(function Fake(props, ref) {
		rsvpView.renders++;
		rsvpView.report = props.onPositionChange;
		rsvpView.lookup = props.onLookup;
		rsvpView.wordIndex = props.bookWordIndex;
		rsvpView.audio = props.audio;
		React.useImperativeHandle(ref, () => ({
			pause: () => {
				rsvpView.calls.push("pause");
				props.onPositionChange(rsvpView.shown, false);
			},
			togglePlayPause: () => rsvpView.calls.push("toggle"),
			followVoice: (word: number) => rsvpView.calls.push(`follow ${word}`),
			forwardWord: () => rsvpView.calls.push("forward"),
			backWord: () => rsvpView.calls.push("back"),
			stepWpm: (direction: number) => rsvpView.calls.push(`wpm ${direction}`),
		}));
		React.useEffect(() => {
			rsvpView.initialWord = props.initialWord;
			rsvpView.shown = props.initialWord;
			return () => props.onPositionChange(props.initialWord, false);
		}, []);
		return <div data-testid="fake-rsvp" />;
	});
	return { default: React.memo(Fake) };
});
vi.mock("@/pages/reader/use-reading-session", async (importOriginal) => {
	const real = await importOriginal<typeof import("@/pages/reader/use-reading-session")>();
	return {
		...real,
		useReadingSession(options: Parameters<typeof real.useReadingSession>[0]) {
			sittingIsReading.last = options.isReading;
			sittingIsReading.renders++;
			return real.useReadingSession(options);
		},
	};
});
vi.mock("@/pages/reader/dictionary-modal", () => ({
	default: ({ word, lang }: { word: string | null; lang?: string | null }) =>
		word ? <output data-testid="dictionary">{`${word}/${lang}`}</output> : null,
}));
vi.mock("@/pages/reader/use-read-aloud", async () => {
	const React = await import("react");
	return {
		useReadAloud(options: ReadAloudOptions) {
			const [status, setStatus] = React.useState<"off" | "playing" | "paused">("off");
			readAloud.options = options;
			const spokenWordRef = React.useRef<number | null>(null);
			return {
				status,
				spokenWordRef,
				toggle: React.useCallback(() => {
					// The read-aloud hook reads the start word before it calls onBeforeStart.
					readAloud.startWord = readAloud.options?.getStartWord() ?? -1;
					readAloud.options?.onBeforeStart();
					setStatus((was) => (was === "playing" ? "paused" : "playing"));
				}, []),
				stop: React.useCallback(() => {
					readAloud.stopped++;
					setStatus("off");
				}, []),
				readFromView: React.useCallback(() => {}, []),
				moveTo: () => {},
				skip: React.useCallback((direction: 1 | -1) => readAloud.skips.push(direction), []),
				measuredWpm: null,
				sleepTimer: { endsAt: null, isAtChapterEnd: false },
				setSleepTimer: React.useCallback((choice: unknown) => {
					readAloud.sleepTimer = choice;
				}, []),
			};
		},
	};
});

const { default: ReaderShell } = await import("../shell/reader-shell");
const { peekReaderSession, sessionKey } = await import("../shell/reader-session");
const { allCommands } = await import("@/commands/registry");
const { dispatchCommandKey } = await import("@/commands/dispatcher");
const { ambience } = await import("@/services/ambience/ambience");

const one = "Chapter one opens here.";
const two = "Chapter two goes on.";
const text = `${one}\n\n${two}`;
/** Word 7 is this book's last: reading it finishes the book once (LESE-327), a render these tests do not count. */
async function finishedBefore() {
	db.getBook.mockResolvedValue({ ...(await db.getBook()), finishedAt: 1 });
}
const markup = serializeBookMarkup(
	markupOf({
		blocks: [
			block("paragraph", { start: 0, end: one.length }),
			block("paragraph", { start: one.length + 2, end: text.length }),
		],
		chapters: [
			{ title: "One", start: textOffset(0) },
			{ title: "Two", start: textOffset(one.length + 2) },
		],
	}),
);
let bookCounter = 0;
let bookId = "";

beforeEach(() => {
	bookId = `playback-${++bookCounter}`;
	db.getBook.mockResolvedValue({
		id: bookId,
		title: "Two Paragraphs",
		wordPosition: 5,
		updatedAt: 1,
		lastRead: 1,
		contentRev: 1,
		seriesId: null,
		language: "en",
		tokenizerVersion: 1,
	});
	db.getBookContent.mockResolvedValue({ bookId, content: text, markup });
	db.loadBookWordIndex.mockResolvedValue(WordIndex.build(text));
	db.getSettings.mockResolvedValue({ readerFontFamily: "sans", readerFontSize: 18 });
	appearance.paginationStyle = "scroll";
	rsvpView.renders = 0;
	rsvpView.calls = [];
	readAloud.stopped = 0;
	readAloud.skips = [];
	readAloud.sleepTimer = null;
});

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.clearAllMocks();
});

async function settle(r: Rendered) {
	for (let i = 0; i < 20; i++) await flush();
	return r;
}
const openReady = async () => settle(await render(<ReaderShell id={bookId} />));
const controller = () =>
	peekReaderSession(sessionKey(bookId, 1, text.length, markup.length))?.controller;
const savedWords = () =>
	(db.writeReaderPosition.mock.calls as unknown as [string, { wordPosition: number }][]).map(
		([, row]) => row.wordPosition,
	);
const twoFingerTap = (r: Rendered) => {
	const host = r.container.querySelector("[data-testid=reader-text]") as HTMLElement;
	const fingers = [
		{ identifier: 0, clientX: 20, clientY: 10 },
		{ identifier: 1, clientX: 120, clientY: 10 },
	];
	const touch = (type: string, touches: typeof fingers) =>
		Object.assign(new Event(type), { touches, changedTouches: fingers });
	host.dispatchEvent(touch("touchstart", fingers));
	host.dispatchEvent(touch("touchend", []));
};
const pressKey = (key: string) =>
	dispatchCommandKey(new KeyboardEvent("keydown", { key, cancelable: true }), allCommands());
const during = async (r: Rendered, run: () => unknown) => {
	await act(async () => {
		run();
	});
	await settle(r);
};

describe("RSVP on the reader", () => {
	it("opens in RSVP when the default reader mode is RSVP", async () => {
		db.getSettings.mockResolvedValue({
			readerFontFamily: "sans",
			readerFontSize: 18,
			defaultReaderMode: "rsvp",
		});
		view = await openReady();
		expect(view.container.querySelector("[data-testid=fake-rsvp]")).not.toBeNull();
		expect(controller()?.playback()).toBe("rsvp");
		expect(rsvpView.initialWord).toBe(5);
		expect(savedWords()).toEqual([]);

		await click(view.getButton("Switch to standard reader"));
		await settle(view);
		expect(view.container.querySelector("[data-testid=fake-rsvp]")).toBeNull();
	});

	it("opened at a search result with the default mode RSVP, it browses there and saves nothing", async () => {
		db.getSettings.mockResolvedValue({
			readerFontFamily: "sans",
			readerFontSize: 18,
			defaultReaderMode: "rsvp",
		});
		view = await settle(await render(<ReaderShell id={bookId} at={2} />));
		expect(controller()?.playback()).toBeNull();
		expect(controller()?.kept().word).toBe(2);
		expect(controller()?.browseAnchor()?.word).toBe(5);
		expect(savedWords()).toEqual([]);
		expect(db.updateBook).not.toHaveBeenCalled();
	});

	it("opened at a library text hit, it marks the query's words there and saves nothing (LESE-413.9)", async () => {
		view = await settle(await render(<ReaderShell id={bookId} at={4} query="CHAPTER" />));
		expect(view.text()).toContain("Hit 2 of 2");
		expect(controller()?.kept().word).toBe(4);
		expect(savedWords()).toEqual([]);
		expect(db.updateBook).not.toHaveBeenCalled();
	});

	it("opens in RSVP from ?mode=rsvp with the default mode standard", async () => {
		view = await settle(await render(<ReaderShell id={bookId} isRsvpStart />));
		expect(controller()?.playback()).toBe("rsvp");
		expect(savedWords()).toEqual([]);
	});

	it("keeps a ?mode=rsvp the route clears before the reader is up, and takes one on a reader already open", async () => {
		const r = await render(<ReaderShell id={bookId} isRsvpStart />);
		view = r;
		await r.rerender(<ReaderShell id={bookId} />);
		await settle(r);
		expect(controller()?.playback()).toBe("rsvp");
		r.unmount();

		view = await openReady();
		expect(controller()?.playback()).toBeNull();
		await view.rerender(<ReaderShell id={bookId} isRsvpStart />);
		await view.rerender(<ReaderShell id={bookId} />);
		await settle(view);
		expect(controller()?.playback()).toBe("rsvp");
	});

	it("leaving fullscreen pauses RSVP, and the Escape that left it stays in RSVP", async () => {
		let element: Element | null = null;
		const change = (next: Element | null) => {
			element = next;
			document.dispatchEvent(new Event("fullscreenchange"));
		};
		Object.defineProperty(document, "fullscreenElement", {
			configurable: true,
			get: () => element,
		});
		try {
			view = await settle(await render(<ReaderShell id={bookId} isRsvpStart />));
			await during(view, () => change(document.documentElement));
			expect(rsvpView.calls).toEqual([]);
			await during(view, () => change(null));
			expect(rsvpView.calls).toEqual(["pause"]);
			await during(view, () =>
				dispatchCommandKey(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })),
			);
			expect(controller()?.playback()).toBe("rsvp");
		} finally {
			Reflect.deleteProperty(document, "fullscreenElement");
		}
	});

	it("the RSVP keys drive RSVP: Space plays, arrows step, Escape leaves", async () => {
		view = await openReady();
		const press = (key: string) =>
			during(view as Rendered, () =>
				dispatchCommandKey(new KeyboardEvent("keydown", { key, cancelable: true })),
			);
		await press(" ");
		expect(rsvpView.calls).toEqual([]);
		await click(view.getButton("Switch to RSVP reader"));
		await press(" ");
		await press("ArrowRight");
		await press("ArrowLeft");
		await press("ArrowUp");
		expect(rsvpView.calls).toEqual(["toggle", "forward", "back", "wpm 1"]);
		await press("Escape");
		expect(controller()?.playback()).toBeNull();
	});

	it("opens at the reader's word; back in the layout at RSVP's word, its unmount report of an older word is ignored (trap 1)", async () => {
		view = await openReady();
		await click(view.getButton("Switch to RSVP reader"));
		expect(rsvpView.initialWord).toBe(5);
		expect(controller()?.playback()).toBe("rsvp");
		expect(view.container.querySelector("[data-testid=reader-text]")?.className).toContain(
			"invisible",
		);

		await during(view, () => {
			rsvpView.shown = 1;
		});
		await click(view.getButton("Switch to standard reader"));
		expect(view.container.querySelector("[data-testid=fake-rsvp]")).toBeNull();
		expect(controller()?.playback()).toBeNull();
		expect(controller()?.word()).toBe(1);
		expect(savedWords()).toEqual([1]);
	});

	it("the palette switches to RSVP and back", async () => {
		view = await openReady();
		const toggle = () => allCommands().find((c) => c.id === "reader.rsvp-toggle");
		expect(toggle()?.title).toBe("Switch to RSVP reader");
		await during(view, () => toggle()?.run());
		expect(controller()?.playback()).toBe("rsvp");
		expect(toggle()?.title).toBe("Switch to standard reader");
		expect(view.container.querySelector("header")?.dataset.column, "RSVP's column").toBe("700px");
		await during(view, () => {
			rsvpView.shown = 2;
		});
		await during(view, () => toggle()?.run());
		expect(view.container.querySelector("[data-testid=fake-rsvp]")).toBeNull();
		expect(controller()?.word()).toBe(2);
		expect(view.container.querySelector("header")?.dataset.column).toBe("608px");
	});

	it("a cadence save re-renders the reader but never the view showing the words (trap 2)", async () => {
		await finishedBefore();
		view = await openReady();
		await click(view.getButton("Switch to RSVP reader"));
		const renders = rsvpView.renders;
		await during(view, () => rsvpView.report?.(6, true));
		await during(view, () => rsvpView.report?.(7, false));
		expect(controller()?.word()).toBe(7);
		expect(savedWords()).toEqual([6, 7]);
		expect(rsvpView.renders).toBe(renders);
	});

	it("N13d: RSVP runs only on the book's canonical word index: while it loads there is no reader, no RSVP and no save", async () => {
		const canonical = WordIndex.build(text);
		let loaded!: (index: WordIndex) => void;
		db.loadBookWordIndex.mockReturnValueOnce(
			new Promise<WordIndex>((resolve) => {
				loaded = resolve;
			}),
		);
		view = await openReady();
		expect(view.container.querySelector("[data-testid=reader-text]")).toBeNull();
		expect(allCommands().find((c) => c.id === "reader.rsvp-toggle")).toBeUndefined();
		expect(controller()).toBeUndefined();
		expect(savedWords()).toEqual([]);

		await during(view, () => loaded(canonical));
		await click(view.getButton("Switch to RSVP reader"));
		expect(rsvpView.wordIndex).toBe(canonical);
	});

	it("M2: a contents jump from RSVP leaves RSVP and previews the chapter in the layout, saving nothing there", async () => {
		view = await openReady();
		await click(view.getButton("Switch to RSVP reader"));
		rsvpView.shown = 5;
		await during(view, () =>
			allCommands()
				.find((c) => c.id === "reader.chapter.0")
				?.run(),
		);
		expect(view.container.querySelector("[data-testid=fake-rsvp]")).toBeNull();
		expect(controller()?.playback()).toBeNull();
		expect(controller()?.kept().word).toBe(0);
		expect(controller()?.browseAnchor()?.word).toBe(5);
		expect(controller()?.word()).toBe(5);
		expect(savedWords()).not.toContain(0);
	});

	it("in RSVP the bookmark marks the word RSVP shows, not the layout's page under it", async () => {
		view = await openReady();
		await click(view.getButton("Switch to RSVP reader"));
		await during(view, () => rsvpView.report?.(7, false));
		const bookmark = allCommands().find((c) => c.id === "reader.bookmark");
		await during(view, () => bookmark?.run());
		expect(db.addBookmark).toHaveBeenCalledWith({ bookId, word: 7 });
	});

	it("Look up on the word shown opens the dictionary in the book's language", async () => {
		view = await openReady();
		await click(view.getButton("Switch to RSVP reader"));
		await during(view, () => rsvpView.lookup?.("Opens"));
		expect(view.container.querySelector("[data-testid=dictionary]")?.textContent).toBe("Opens/en");
	});

	it("leaving mid-play saves the word on screen the engine had not reported yet (trap 4)", async () => {
		view = await openReady();
		await click(view.getButton("Switch to RSVP reader"));
		await during(view, () => rsvpView.report?.(6, true));
		rsvpView.shown = 7;
		view.unmount();
		view = undefined;
		await flush();
		expect(savedWords()).toEqual([6, 7]);
		// The session outlives the reader by its grace: a remount must find no owner left.
		expect(controller()?.playback()).toBeNull();
	});
});

describe("book repair on open (LESE-302.1)", () => {
	it("stores the counted word total of a book whose row holds 0, and leaves its position alone", async () => {
		db.getBook.mockResolvedValue({ ...(await db.getBook()), wordCount: 0 });
		view = await openReady();
		expect(db.setMissingWordCount).toHaveBeenCalledWith(bookId, WordIndex.build(text).wordCount);
		expect(savedWords(), "no position is written for it").toEqual([]);
		expect(controller()?.word()).toBe(5);
	});

	it("asks for the image rows the book's anchors miss, with the keys it has", async () => {
		const imageAnchors = JSON.stringify([{ key: "art", start: 0 }]);
		db.getBookContent.mockResolvedValue({ bookId, content: text, markup, imageAnchors });
		view = await openReady();
		expect(repairMissingImages).toHaveBeenCalledWith(
			{ id: bookId, filePath: undefined },
			[{ key: "art", start: 0 }],
			[],
			true,
		);
	});

	it("repairs nothing when the stored images could not be read, so no image counts as missing", async () => {
		const imageAnchors = JSON.stringify([{ key: "art", start: 0 }]);
		db.getBookContent.mockResolvedValue({ bookId, content: text, markup, imageAnchors });
		db.getBookImages.mockRejectedValueOnce(new Error("db"));
		view = await openReady();
		expect(repairMissingImages).not.toHaveBeenCalled();
	});
});

describe("read aloud on the reader", () => {
	it("a spoken word re-renders only what shows the position, not the reader's frame (LESE-258)", async () => {
		await finishedBefore();
		view = await openReady();
		await click(view.getButton("Listen"));
		const before = sittingIsReading.renders;
		for (const word of [6, 7, 8, 9, 6, 7, 8, 9, 6, 7])
			await during(view, () => readAloud.options?.onWord(word));
		expect(controller()?.word()).toBe(7);
		console.log(`[perf] frame renders over 10 spoken words: ${sittingIsReading.renders - before}`);
		expect(sittingIsReading.renders - before).toBe(0);
	});

	it("the voice owns the position while it speaks and leaving mid-speech saves the latest word (trap 4)", async () => {
		view = await openReady();
		await click(view.getButton("Listen"));
		expect(controller()?.playback()).toBe("voice");
		await during(view, () => readAloud.options?.onWord(6));
		await during(view, () => readAloud.options?.onWord(7));
		expect(controller()?.word()).toBe(7);
		expect(savedWords()).toEqual([6]);
		view.unmount();
		view = undefined;
		await flush();
		expect(savedWords()).toEqual([6, 7]);
		// The session outlives the reader by its grace: a remount must find no owner left.
		expect(controller()?.playback()).toBeNull();
	});

	it("puts its controls above the progress bar, which would cover them over the text (LESE-247)", async () => {
		view = await openReady();
		await click(view.getButton("Listen"));
		const pause = view.getButton("Pause listening");
		const bar = view.container.querySelector("[data-testid=reader-scrub-bar]");
		expect(pause.closest(".bottom-full")?.parentElement).toBe(bar?.parentElement);
		expect(view.container.querySelector("[data-testid=reader-text]")?.contains(pause)).toBe(false);
	});

	it("Listen while browsing reads from the word in view, not from where the browse began", async () => {
		view = await openReady();
		await during(view, () => controller()?.jump(1));
		expect(controller()?.browseAnchor()?.word).toBe(5);
		await click(view.getButton("Listen"));
		expect(readAloud.startWord).toBe(1);
		expect(controller()?.browseAnchor()).toBeNull();
		expect(controller()?.word()).toBe(1);
	});

	it("listening is not counted as reading: read aloud logs its own time", async () => {
		view = await openReady();
		expect(sittingIsReading.last).toBe(true);
		await click(view.getButton("Listen"));
		expect(sittingIsReading.last).toBe(false);
		await click(view.getButton("Stop listening"));
		expect(sittingIsReading.last).toBe(true);
	});

	it("Stop hands the position back to the view; RSVP stops the voice before it takes over", async () => {
		view = await openReady();
		await click(view.getButton("Listen"));
		await click(view.getButton("Stop listening"));
		expect(controller()?.playback()).toBeNull();
		expect(view.queryButton("Stop listening")).toBeNull();

		await click(view.getButton("Listen"));
		await click(view.getButton("Switch to RSVP reader"));
		expect(readAloud.stopped).toBe(2);
		expect(controller()?.playback()).toBe("rsvp");
	});

	it("a two-finger tap pauses the voice with the sitting and the next one resumes both (LESE-302.2)", async () => {
		view = await openReady();
		await click(view.getButton("Listen"));
		await during(view, () => twoFingerTap(view as Rendered));
		expect(view.queryButton("Pause listening"), "the voice paused").toBeNull();
		expect(view.container.querySelector("[data-testid=session-pause-overlay]")).not.toBeNull();
		await during(view, () => twoFingerTap(view as Rendered));
		expect(view.container.querySelector("[data-testid=session-pause-overlay]")).toBeNull();
		expect(view.queryButton("Pause listening"), "and plays again").not.toBeNull();
	});

	it("P pauses the sitting with the voice and P again resumes both; the palette lists it (LESE-409)", async () => {
		view = await openReady();
		const pause = () => allCommands().find((command) => command.id === "reader.pause");
		expect(pause()).toMatchObject({ title: "Pause reading", keys: ["p"], scope: "reader" });
		await click(view.getButton("Listen"));
		await during(view, () => pressKey("p"));
		expect(view.queryButton("Pause listening"), "the voice paused").toBeNull();
		expect(view.container.querySelector("[data-testid=session-pause-overlay]")).not.toBeNull();
		expect(pause()?.title).toBe("Resume reading");
		await during(view, () => pressKey("p"));
		expect(view.container.querySelector("[data-testid=session-pause-overlay]")).toBeNull();
		expect(view.queryButton("Pause listening"), "and plays again").not.toBeNull();
	});

	it("ambient sound is silent under Listen, playing or paused, and under a session pause (LESE-431)", async () => {
		const held: string[] = [];
		const block = vi.spyOn(ambience, "block").mockImplementation((reason) => {
			held.push(reason);
			return () => void held.splice(held.indexOf(reason), 1);
		});
		try {
			view = await openReady();
			expect(held).toEqual([]);
			await click(view.getButton("Listen"));
			expect(held).toEqual(["voice"]);
			await click(view.getButton("Pause listening"));
			expect(held).toEqual(["voice"]);
			await click(view.getButton("Stop listening"));
			expect(held).toEqual([]);
			await during(view, () => pressKey("p"));
			expect(held).toEqual(["session-paused"]);
			await during(view, () => pressKey("p"));
			expect(held).toEqual([]);
		} finally {
			block.mockRestore();
		}
	});

	it("a two-finger tap resumes no voice the user paused before it (LESE-302.2)", async () => {
		view = await openReady();
		await click(view.getButton("Listen"));
		await click(view.getButton("Pause listening"));
		await during(view, () => twoFingerTap(view as Rendered));
		await during(view, () => twoFingerTap(view as Rendered));
		expect(view.container.querySelector("[data-testid=session-pause-overlay]")).toBeNull();
		expect(view.queryButton("Pause listening")).toBeNull();
	});

	it("with Follow the voice off the view stays; v and the palette's Back to voice bring it to the spoken word (LESE-302.2)", async () => {
		db.getSettings.mockResolvedValue({
			readerFontFamily: "sans",
			readerFontSize: 18,
			ttsFollow: false,
		});
		view = await openReady();
		await click(view.getButton("Listen"));
		const backToVoice = () => allCommands().find((c) => c.id === "listen.back-to-voice");
		expect(backToVoice()?.when?.()).toBe(false);
		await during(view, () => readAloud.options?.onWord(7));
		expect(controller()?.word(), "the spoken word is the position").toBe(7);
		expect(controller()?.browseAnchor()?.word, "while the view stays").toBe(7);
		expect(backToVoice()?.title).toBe("Back to voice");
		expect(backToVoice()?.when?.()).toBe(true);
		const back = vi.spyOn(controller() as NonNullable<ReturnType<typeof controller>>, "back");
		await during(view, () => pressKey("v"));
		expect(back).toHaveBeenCalledOnce();
	});

	it("with Follow the voice off, Listen after a stop reads on from the last spoken word and saves no older one (LESE-302.2)", async () => {
		db.getSettings.mockResolvedValue({
			readerFontFamily: "sans",
			readerFontSize: 18,
			ttsFollow: false,
		});
		view = await openReady();
		await click(view.getButton("Listen"));
		await during(view, () => readAloud.options?.onWord(3));
		await during(view, () => readAloud.options?.onWord(6));
		await click(view.getButton("Stop listening"));
		await click(view.getButton("Listen"));
		expect(readAloud.startWord).toBe(6);
		expect(controller()?.word()).toBe(6);
		expect(controller()?.browseAnchor()?.word, "the view still stays").toBe(6);
		await flush();
		expect(savedWords()).not.toContain(5);
		expect(savedWords().at(-1)).toBe(6);
	});

	it("with Follow the voice off, RSVP audio still keeps the hidden layout on the spoken word (LESE-302.2)", async () => {
		db.getSettings.mockResolvedValue({
			readerFontFamily: "sans",
			readerFontSize: 18,
			ttsFollow: false,
			rsvpAudio: true,
		});
		view = await openReady();
		await click(view.getButton("Switch to RSVP reader"));
		await during(view, () => rsvpView.audio?.onTogglePlay());
		expect(controller()?.playback()).toBe("voice");
		await during(view, () => readAloud.options?.onWord(7));
		expect(controller()?.browseAnchor()).toBeNull();
		expect(controller()?.kept().word).toBe(7);
	});

	it("with Follow the voice off, Listen after a jump reads from the jumped-to spot and saves nothing else, also after a stop (LESE-302.2)", async () => {
		db.getSettings.mockResolvedValue({
			readerFontFamily: "sans",
			readerFontSize: 18,
			ttsFollow: false,
		});
		view = await openReady();
		await during(view, () => controller()?.jump(2));
		await flush();
		const before = savedWords().length;
		await click(view.getButton("Listen"));
		expect(readAloud.startWord).toBe(2);
		await flush();
		expect(savedWords().slice(before)).toEqual([2]);
		await during(view, () => readAloud.options?.onWord(6));
		await click(view.getButton("Stop listening"));
		await during(view, () => controller()?.jump(3));
		await click(view.getButton("Listen"));
		expect(readAloud.startWord, "a jump after the stop is the reader's spot").toBe(3);
	});

	it("with Follow the voice off, entering RSVP with audio under a playing voice brings the hidden layout to it (LESE-302.2)", async () => {
		db.getSettings.mockResolvedValue({
			readerFontFamily: "sans",
			readerFontSize: 18,
			ttsFollow: false,
			rsvpAudio: true,
		});
		view = await openReady();
		await click(view.getButton("Listen"));
		await during(view, () => readAloud.options?.onWord(3));
		expect(controller()?.kept().word, "the page view stays").toBe(5);
		await click(view.getButton("Switch to RSVP reader"));
		expect(controller()?.browseAnchor()).toBeNull();
		expect(controller()?.kept().word).toBe(3);
		await during(view, () => readAloud.options?.onWord(6));
		expect(controller()?.browseAnchor()).toBeNull();
		expect(controller()?.kept().word).toBe(6);
	});

	it("with Follow the voice off, RSVP without audio starts at the spoken word and saves no older view word (LESE-302.2)", async () => {
		db.getSettings.mockResolvedValue({
			readerFontFamily: "sans",
			readerFontSize: 18,
			ttsFollow: false,
		});
		view = await openReady();
		await click(view.getButton("Listen"));
		await during(view, () => readAloud.options?.onWord(3));
		await during(view, () => readAloud.options?.onWord(6));
		await click(view.getButton("Switch to RSVP reader"));
		expect(controller()?.playback()).toBe("rsvp");
		expect(controller()?.word()).toBe(6);
		await flush();
		expect(savedWords()).not.toContain(5);
		expect(savedWords().at(-1)).toBe(6);
	});

	it("l in RSVP turns RSVP audio on (LESE-302.2)", async () => {
		view = await openReady();
		await during(view, () => pressKey("r"));
		expect(controller()?.playback()).toBe("rsvp");
		const listen = allCommands().find((c) => c.id === "listen.toggle");
		expect(listen?.title).toBe("Turn RSVP audio on");
		await during(view, () => pressKey("l"));
		expect(updateSetting).toHaveBeenCalledWith("rsvpAudio", true);
		expect(rsvpView.calls).toContain("pause");
	});

	it("the header's Listen only opens and closes read-aloud; pausing is the controls' (LESE-275)", async () => {
		view = await openReady();
		await click(view.getButton("Listen"));
		const stops = () => [
			...(view?.container.querySelectorAll<HTMLButtonElement>("[aria-label='Stop listening']") ??
				[]),
		];
		expect(stops(), "the header's and the controls'").toHaveLength(2);
		await click(view.getButton("Pause listening"));
		await click(stops()[0]);
		expect(controller()?.playback()).toBeNull();
		await click(view.getButton("Listen"));
		await click(stops()[1]);
		expect(controller()?.playback()).toBeNull();
		expect(view.container.querySelector(".read-aloud-controls")).toBeNull();
		expect(view.getButton("Listen")).toBeTruthy();
	});

	it("leaves RSVP's play control to the RSVP view, with no second one and no voice pill (LESE-236)", async () => {
		view = await openReady();
		await click(view.getButton("Switch to RSVP reader"));
		const shell = [...view.container.querySelectorAll("button")].filter(
			(b) => !b.closest("[data-testid=fake-rsvp]"),
		);
		const names = shell.map((b) => b.getAttribute("aria-label") ?? b.textContent?.trim());
		for (const name of ["Play", "Pause", "Stop", "Listen", "Stop listening", "Pause listening"])
			expect(names).not.toContain(name);
		expect(names).toContain("Switch to standard reader");
	});
});

describe("the reading ruler under playback (LESE-92.26)", () => {
	it("is off when the setting is off and follows the reading word when on", async () => {
		appearance.readingRuler = { isOn: false, lines: 2 };
		try {
			view = await openReady();
			expect(ruler.lines).toBeNull();
		} finally {
			appearance.readingRuler = { isOn: true, lines: 2 };
		}
		view.unmount();
		view = await openReady();
		expect(ruler.lines).toBe(2);
		await during(view, () => controller()?.jump(1));
		await during(view, () => controller()?.readFromHere());
		expect(controller()?.word()).not.toBe(5);
		expect(ruler.reading).toBe(controller()?.word());
	});

	it("hides while RSVP shows the words and comes back on the layout", async () => {
		view = await openReady();
		expect(ruler.lines).toBe(2);
		expect(ruler.reading).toBe(5);
		await click(view.getButton("Switch to RSVP reader"));
		expect(ruler.lines).toBeNull();
		await click(view.getButton("Switch to standard reader"));
		expect(ruler.lines).toBe(2);
	});

	it("follows the spoken word while the voice reads, then the reading word again", async () => {
		view = await openReady();
		await click(view.getButton("Listen"));
		await during(view, () => readAloud.options?.onWord(7));
		expect(ruler.spoken).toBe(7);
		expect(ruler.reading).toBe(7);
		await click(view.getButton("Stop listening"));
		expect(ruler.spoken).toBeNull();
		expect(ruler.lines).toBe(2);
	});
});
