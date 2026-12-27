import { serializeBookMarkup, WordIndex } from "@lesefluss/core";
import type React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, flush, type Rendered, render } from "../../test/render";
import { block, markupOf } from "../dom/__tests__/fixture";

const db = vi.hoisted(() => ({
	updateBook: vi.fn(),
	getBook: vi.fn(),
	getBookContent: vi.fn(),
	loadBookWordIndex: vi.fn(),
	getSettings: vi.fn(),
	getBookImageData: vi.fn(),
	getHighlights: vi.fn(async () => []),
	getHighlightsByBook: vi.fn(async () => []),
	addHighlight: vi.fn(async (_row: { id: string }) => undefined),
	updateHighlight: vi.fn(),
	deleteHighlight: vi.fn(),
	getEntriesForBook: vi.fn(async () => []),
	writeReaderPosition: vi.fn(async () => ({ isWritten: true })),
	getBookmarksByBook: vi.fn(async () => []),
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
	isEinkMode: false,
}));
/** A words goal met at word `metFrom`, read from word 0 today. */
const goal = vi.hoisted(() => ({
	words: [] as number[],
	metFrom: 20,
	plan: {
		id: "plan",
		dayStartWord: 0,
		furthestTodayWord: 0,
		dailyTarget: { words: 20, percent: 40 },
		dailyMinutes: null,
		progressToday: { minutes: 0 },
		pace: { wpm: 250 },
		isComplete: false,
	},
}));
const reminders = vi.hoisted(() => ({ sync: vi.fn() }));
const buddy = vi.hoisted(() => ({
	running: vi.fn(),
	live: vi.fn(),
	markers: vi.fn(),
}));
const discussion = vi.hoisted(() => ({
	use: vi.fn(),
	refetchAsYouRead: vi.fn(),
	pushPosition: vi.fn(async () => {}),
	post: vi.fn(),
	share: vi.fn(),
}));
const sitting = vi.hoisted(() => ({
	getLiveRate: () => 312,
	args: [] as { isPlayingElsewhere?: boolean }[],
}));
const mini = vi.hoisted(() => ({
	options: null as null | Record<string, (...args: never[]) => unknown>,
	state: { isAttached: false, isPlaying: false },
	takeover: vi.fn(),
	open: vi.fn(async () => true),
	close: vi.fn(),
}));

vi.mock("@/contexts/sync-context-value", () => ({ useSyncContext: () => ({ isLoggedIn: true }) }));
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
vi.mock("@/services/db/queries", () => ({ queries: db }));
const input = vi.hoisted(() => ({
	handlers: [] as { tap?: (x: number) => void }[],
	targets: [] as HTMLElement[],
	books: [] as import("../input/attach-input").BookInput[],
}));
vi.mock("../input/attach-input", async (importOriginal) => {
	const real = await importOriginal<typeof import("../input/attach-input")>();
	return {
		...real,
		attachInput: (...args: Parameters<typeof real.attachInput>) => {
			input.handlers.push(args[2]);
			input.targets.push(args[0]);
			const book = real.attachInput(...args);
			input.books.push(book);
			return book;
		},
	};
});
/**
 * The comment markers drawn, which of them are placed, and where a tap finds one:
 * happy-dom lays nothing out to measure. All are placed unless `placed` names some.
 */
const markers = vi.hoisted(() => ({
	set: [] as { word: number; count: number }[][],
	at: null as number | null,
	placed: null as number[] | null,
}));
vi.mock("../overlays/discussion-markers", async (importOriginal) => {
	const real = await importOriginal<typeof import("../overlays/discussion-markers")>();
	return {
		...real,
		createDiscussionMarkers: (...args: Parameters<typeof real.createDiscussionMarkers>) => {
			const made = real.createDiscussionMarkers(...args);
			let shownTo: ((words: readonly number[]) => void) | null = null;
			return {
				...made,
				set: (next: { word: number; count: number }[]) => {
					markers.set.push(next);
					made.set(next);
					shownTo?.(next.map((m) => m.word).filter((w) => markers.placed?.includes(w) ?? true));
				},
				onShown: (listener: typeof shownTo) => {
					shownTo = listener;
				},
				markerAt: () => markers.at,
			};
		},
	};
});
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRouter: () => ({ navigate: vi.fn() }),
	Link: (props: { children: React.ReactNode; onClick?: () => void }) => (
		<a
			href="/"
			onClick={(e) => {
				e.preventDefault();
				props.onClick?.();
			}}
		>
			{props.children}
		</a>
	),
}));
vi.mock("@/contexts/book-sync-context", () => ({
	useBookSync: () => ({
		pushPosition: discussion.pushPosition,
		onDevicePositionUpdate: () => () => {},
	}),
}));
vi.mock("@/pages/reader/reader-font", () => ({ loadReaderFont: async () => {} }));
vi.mock("@/hooks/use-appearance-settings", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useAppearanceSettings: () => appearance,
}));
vi.mock("@/pages/reader/use-reader-goal", () => ({
	useReaderGoal: (_book: unknown, word: number) => {
		goal.words.push(word);
		return {
			goalDivider: undefined,
			goalPlan: goal.plan,
			goalToday: { isMet: word >= goal.metFrom, done: word },
			reportFurthestRead: () => {},
		};
	},
}));
vi.mock("@/pages/reader/goal-chip", () => ({
	GoalChip: ({ today }: { today: { done: number; isMet: boolean } }) => (
		<span data-testid="goal-chip" data-met={today.isMet}>
			Today {today.done}
		</span>
	),
}));
vi.mock("@/services/goal-reminders", () => ({ requestReminderSync: reminders.sync }));
vi.mock("@/pages/reader/buddy-read-markers", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRunningBuddyRead: buddy.running,
	useBuddyReadMarkers: buddy.markers,
}));
vi.mock("@/pages/reader/live-board", () => ({ useLiveReading: buddy.live }));
vi.mock("@/services/social/buddy-read-discussion", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useDiscussion: discussion.use,
	useRefetchDiscussionAsYouRead: () => discussion.refetchAsYouRead,
	usePostComment: () => ({ mutate: discussion.post, isPending: false }),
	useShareHighlight: () => ({ mutate: discussion.share, isPending: false }),
}));
vi.mock("@/pages/reader/use-reading-session", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/pages/reader/use-reading-session")>();
	return {
		...original,
		useReadingSession: (args: Parameters<typeof original.useReadingSession>[0]) => {
			sitting.args.push(args);
			return { ...original.useReadingSession(args), getLiveRate: sitting.getLiveRate };
		},
	};
});
vi.mock("@/pages/reader/rsvp-view", async () => {
	const React = await import("react");
	type Props = { initialWord: number; onPositionChange(word: number, isPlaying: boolean): void };
	const Fake = React.forwardRef<unknown, Props>(function Fake(props, ref) {
		React.useImperativeHandle(ref, () => ({
			pause: () => props.onPositionChange(props.initialWord, false),
			togglePlayPause: () => {},
		}));
		return <div data-testid="fake-rsvp" />;
	});
	return { default: Fake };
});
vi.mock("@/pages/mini/use-mini-follow", () => ({
	useMiniFollow: (options: Record<string, (...args: never[]) => unknown>) => {
		mini.options = options;
		return { ...mini.state, takeover: mini.takeover, isPlayingNow: () => mini.state.isPlaying };
	},
}));
vi.mock("@/pages/mini/open-mini", () => ({
	isMiniAvailable: () => true,
	openMini: mini.open,
	closeMini: mini.close,
}));
vi.mock("@/hooks/use-media-query", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/hooks/use-media-query")>();
	// Touch, so ⋯ opens its sheet: happy-dom matches (pointer: fine).
	return {
		...original,
		useMediaQuery: (q: string) => {
			const matches = original.useMediaQuery(q);
			return q !== original.FINE_POINTER_QUERY && matches;
		},
	};
});

const { default: ReaderShell } = await import("../shell/reader-shell");
const { peekReaderSession, sessionKey } = await import("../shell/reader-session");
const { allCommands } = await import("@/commands/registry");
const { commitRemovals } = await import("@/services/db/hooks/undoable-removal");

const paragraphs = Array.from({ length: 4 }, (_, p) =>
	Array.from({ length: 12 }, (_, w) => `p${p}w${w}`).join(" "),
);
const text = paragraphs.join("\n\n");
const starts = paragraphs.map((_, i) => paragraphs.slice(0, i).join("\n\n").length + (i ? 2 : 0));
const markup = serializeBookMarkup(
	markupOf({
		blocks: paragraphs.map((p, i) =>
			block("paragraph", { start: starts[i], end: starts[i] + p.length }),
		),
	}),
);
let bookCounter = 0;
let bookId = "";
const bookRow = (wordPosition: number) => ({
	id: bookId,
	title: "Four Paragraphs",
	originKey: "origin-1",
	wordPosition,
	updatedAt: 1,
	lastRead: 1,
	contentRev: 1,
	seriesId: null,
});

const marker = (userId: string, name: string, percent: number, live: boolean) => ({
	userId,
	name,
	handle: name.toLowerCase(),
	avatarUrl: null,
	wordPosition: Math.round((percent / 100) * 48),
	percent,
	live: live ? { mode: "scroll", wpm: 250 } : null,
	goal: null,
});

beforeEach(() => {
	bookId = `social-${++bookCounter}`;
	db.getBook.mockResolvedValue(bookRow(3));
	db.getBookContent.mockResolvedValue({ bookId, content: text, markup });
	db.loadBookWordIndex.mockResolvedValue(WordIndex.build(text));
	db.getSettings.mockResolvedValue({ readerFontFamily: "sans", showLiveWpm: true, wpm: 340 });
	buddy.running.mockReturnValue({ id: "read-1", status: "in_progress", originKey: "origin-1" });
	buddy.live.mockReturnValue(new Map());
	buddy.markers.mockReturnValue({
		markers: [marker("u1", "Ada", 50, true), marker("u2", "Ben", 25, false)],
		approximate: false,
	});
	discussion.use.mockReturnValue({ data: undefined, refetch: vi.fn() });
	markers.set = [];
	markers.at = null;
	markers.placed = null;
	goal.words = [];
	sitting.args = [];
	mini.options = null;
	mini.state = { isAttached: false, isPlaying: false };
});

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	appearance.paginationStyle = "scroll";
	vi.clearAllMocks();
});

async function openReady(): Promise<Rendered> {
	const r = await render(<ReaderShell id={bookId} />);
	for (let i = 0; i < 25; i++) await flush();
	return r;
}
const controller = () =>
	peekReaderSession(sessionKey(bookId, 1, text.length, markup.length))?.controller;
const savedWords = () =>
	(db.writeReaderPosition.mock.calls as unknown as [string, { wordPosition: number }][]).map(
		([, row]) => row.wordPosition,
	);
const run = async (fn: () => unknown) => {
	await act(async () => {
		fn();
	});
	for (let i = 0; i < 5; i++) await flush();
};
const chip = (r: Rendered) => r.container.querySelector<HTMLElement>("[data-testid=goal-chip]");

describe("the daily goal", () => {
	it("counts the goal from the reader's word and asks for the reminder sync once today is met", async () => {
		view = await openReady();
		expect(chip(view)?.textContent).toBe("Today 3");
		expect(reminders.sync).not.toHaveBeenCalled();

		await run(() => controller()?.navigate(24, "jump"));
		expect(goal.words.at(-1)).toBe(24);
		expect(chip(view)?.textContent).toBe("Today 24");
		expect(chip(view)?.dataset.met).toBe("true");
		expect(reminders.sync).toHaveBeenCalled();
	});
});

describe("buddy reads", () => {
	it.each([
		"scroll",
		"page",
	] as const)("shows the buddies' markers and who reads now in %s mode", async (mode) => {
		appearance.paginationStyle = mode;
		view = await openReady();
		expect(buddy.running).toHaveBeenLastCalledWith("origin-1", true);
		const [id, wordCount] = buddy.markers.mock.lastCall ?? [];
		expect(id).toBe("read-1");
		expect(wordCount).toBe(48);
		const options = buddy.live.mock.lastCall?.[0];
		expect(options.buddyReadId).toBe("read-1");
		expect(options.mode).toBe(mode);
		expect(options.getPosition()).toBe(3);

		expect(
			view.container.querySelectorAll(".reader-buddy-dot"),
			"at rest the line on the text carries dots, not buttons over the last line (LESE-247)",
		).toHaveLength(2);
		expect(view.container.querySelector(".reader-buddy-marker")).toBeNull();
		const pages = view.container.querySelector<HTMLElement>(".lf-pages");
		if (pages)
			vi.spyOn(pages, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 600));
		await act(async () => input.handlers.at(-1)?.tap?.(150));
		const labels = [...view.container.querySelectorAll(".reader-buddy-marker")].map((m) =>
			m.getAttribute("aria-label"),
		);
		expect(labels).toEqual([
			expect.stringMatching(/^Ada is at 50.*reading now$/),
			expect.stringMatching(/^Ben is at 25/),
		]);
		expect(view.container.querySelector(".reader-progress-label")?.textContent).toContain(
			"1 reading",
		);
	});

	it("shows nothing of a buddy read that is not running", async () => {
		buddy.running.mockReturnValue(null);
		buddy.markers.mockReturnValue({ markers: [], approximate: false });
		view = await openReady();
		expect(buddy.live.mock.lastCall?.[0].buddyReadId).toBeNull();
		expect(view.container.querySelector(".reader-buddy-markers")).toBeNull();
		expect(view.container.textContent).not.toContain("reading");
	});
});

describe("the live wpm", () => {
	it("shows the sitting's rate", async () => {
		view = await openReady();
		expect(view.container.querySelector(".reader-progress-live-wpm")?.textContent).toBe(
			"312 wpm now",
		);
	});
});

describe("Quick RSVP", () => {
	it("opens from the palette at the kept word", async () => {
		view = await openReady();
		const command = allCommands().find((c) => c.id === "reader.mini");
		expect(command?.when?.()).toBe(true);
		await run(() => command?.run());
		expect(mini.open).toHaveBeenCalledWith(bookId);
		const start = mini.options?.getStart("popup" as never) as { startWord: number };
		expect(start.startWord).toBe(3);
		expect(savedWords()).toEqual([]);
	});

	it("opened after a stopped Follow-off voice, it starts at the spoken word and saves no older view word (LESE-302.2)", async () => {
		view = await openReady();
		await run(() => {
			const voice = controller()?.voice(vi.fn(), () => false);
			voice?.spoken(8);
			voice?.stop();
		});
		expect(controller()?.kept().word, "the view stays").toBe(3);
		await run(() =>
			allCommands()
				.find((c) => c.id === "reader.mini")
				?.run(),
		);
		const start = mini.options?.getStart("popup" as never) as { startWord: number };
		expect(start.startWord).toBe(8);
		await flush();
		expect(savedWords()).toEqual([8]);
	});

	it.each([
		[false, "Quick RSVP"],
		[true, "Quick RSVP · on"],
	])("is in ⋯ by touch, and with the window attached (%s) the same entry closes it (LESE-236)", async (isAttached, label) => {
		mini.state = { isAttached, isPlaying: false };
		view = await openReady();
		await click(view.getButton("More actions"));
		const item = [...document.querySelectorAll<HTMLElement>("[role=dialog] button")].find(
			(b) => b.textContent?.trim() === label,
		);
		if (!item) throw new Error(`No ${label} in ⋯`);
		await click(item);
		for (let i = 0; i < 5; i++) await flush();
		expect(isAttached ? mini.close : mini.open).toHaveBeenCalled();
		expect(isAttached ? mini.open : mini.close).not.toHaveBeenCalled();
	});

	it("saves the window's words without taking it over, and a move in the reader takes over", async () => {
		view = await openReady();
		await run(() => mini.options?.onSave(9 as never, true as never));
		expect(savedWords()).toEqual([9]);
		expect(controller()?.word()).toBe(9);
		expect(mini.takeover).not.toHaveBeenCalled();

		await run(() => controller()?.navigate(15, "jump"));
		expect(mini.takeover).toHaveBeenCalledWith(15);
	});

	it("leaving saves the last word the window showed, and that is where the window stops", async () => {
		view = await openReady();
		await run(() => mini.options?.onSave(9 as never, true as never));
		await run(() => mini.options?.onShown(11 as never));
		expect(savedWords()).toEqual([9]);
		view.unmount();
		view = undefined;
		expect(savedWords()).toEqual([9, 11]);
	});

	it("playing on in the window leaves the reader's RSVP and saves the window's words", async () => {
		mini.state = { isAttached: true, isPlaying: false };
		view = await openReady();
		await click(view.getButton("Switch to RSVP reader"));
		expect(controller()?.playback()).toBe("rsvp");
		await run(() => mini.options?.onSave(20 as never, true as never));
		expect(controller()?.playback()).toBeNull();
		expect(controller()?.word()).toBe(20);
		expect(savedWords().at(-1)).toBe(20);
		expect(view.container.querySelector("[data-testid=fake-rsvp]")).toBeNull();
	});

	it("a page hide saves the last word the window showed", async () => {
		view = await openReady();
		await run(() => mini.options?.onShown(11 as never));
		await run(() => window.dispatchEvent(new Event("pagehide")));
		expect(savedWords()).toContain(11);
	});

	it("a move in the reader drops the window's unsaved word, so leaving never saves it over the move", async () => {
		view = await openReady();
		await run(() => mini.options?.onShown(11 as never));
		await run(() => controller()?.navigate(25, "jump"));
		view.unmount();
		view = undefined;
		await flush();
		expect(savedWords()).toEqual([25]);
	});

	it("the window's echo of a takeover is the reader's own word: a page hide keeps the reader's RSVP", async () => {
		mini.state = { isAttached: true, isPlaying: false };
		view = await openReady();
		await click(view.getButton("Switch to RSVP reader"));
		const taken = mini.takeover.mock.lastCall?.[0] as number;
		expect(taken).toBe(3);
		// A shown sent late under the new takeover, then the echo that corrects it.
		await run(() => mini.options?.onShown(1 as never));
		await run(() => mini.options?.onShown(taken as never));
		await run(() => window.dispatchEvent(new Event("pagehide")));
		expect(savedWords()).not.toContain(1);
		expect(controller()?.playback()).toBe("rsvp");
		expect(view.container.querySelector("[data-testid=fake-rsvp]")).not.toBeNull();
	});

	it("the window reads on while the reader is closed: reopened, the reader opens at its newer word", async () => {
		view = await openReady();
		await run(() => mini.options?.onSave(9 as never, true as never));
		view.unmount();
		db.writeReaderPosition.mockClear();
		// The window saved on its own while no reader was open.
		db.getBook.mockResolvedValue({ ...bookRow(30), updatedAt: 5 });
		view = await openReady();
		expect(controller()?.word()).toBe(30);
		expect(savedWords().every((w) => w >= 30)).toBe(true);
		const start = mini.options?.getStart("popup" as never) as { startWord: number };
		expect(start.startWord).toBe(30);
	});

	it("the reader's RSVP taking over from a playing window starts at the window's newest word", async () => {
		mini.state = { isAttached: true, isPlaying: true };
		view = await openReady();
		await run(() => mini.options?.onSave(9 as never, true as never));
		await run(() => mini.options?.onShown(14 as never));
		await click(view.getButton("Switch to RSVP reader"));
		expect(controller()?.playback()).toBe("rsvp");
		expect(controller()?.word()).toBe(14);
		expect(mini.takeover).toHaveBeenLastCalledWith(14);
		expect(savedWords().at(-1)).toBe(14);
	});

	it("while the window plays, a newer position from another device is kept off, as during RSVP", async () => {
		mini.state = { isAttached: true, isPlaying: true };
		view = await openReady();
		await run(() => mini.options?.onSave(9 as never, true as never));
		const session = peekReaderSession(sessionKey(bookId, 1, text.length, markup.length));
		await run(() => session?.considerRow({ wordPosition: 30, updatedAt: Date.now() + 60_000 }));
		expect(controller()?.word()).toBe(9);
	});

	it("while the window plays, the banner shows it and the sitting keeps counting", async () => {
		mini.state = { isAttached: true, isPlaying: true };
		view = await openReady();
		expect(view.container.querySelector("[data-testid=mini-banner]")?.textContent).toContain(
			"Playing in Quick RSVP · 340 wpm",
		);
		expect(sitting.args.at(-1)?.isPlayingElsewhere).toBe(true);
	});
});

const sharedHighlight = (id: string, startWord: number, text: string) => ({
	kind: "highlight" as const,
	id,
	author: { id: "u1", name: "Ada", handle: "ada", avatarUrl: null },
	isOwn: false,
	startWord,
	endWord: startWord + 2,
	createdAt: 1,
	reactions: [],
	text,
	note: null,
	color: "yellow",
});
const openBar = async (r: Rendered) => {
	await act(async () => input.handlers.at(-1)?.tap?.(150));
	for (let i = 0; i < 3; i++) await flush();
	return [...r.container.querySelectorAll<HTMLButtonElement>(".reader-discussion-tick")];
};

describe("the buddy read's discussion", () => {
	beforeEach(() => {
		discussion.use.mockReturnValue({
			data: {
				items: [sharedHighlight("h1", 0, "first words"), sharedHighlight("h2", 30, "later words")],
				nextUnlockWord: 40,
				furthestWord: 3,
			},
			refetch: vi.fn(),
		});
	});

	it("ac-1: the open bar shows a tick with its count at each place, kept for Tab on the resting line", async () => {
		view = await openReady();
		const bar = view.container.querySelector("[data-testid=reader-scrub-bar]");
		expect(bar?.classList.contains("reader-progress-bar--resting")).toBe(true);
		expect(
			bar?.querySelectorAll(".reader-discussion-tick"),
			"CSS hides them at rest until one takes the focus",
		).toHaveLength(2);
		const ticks = await openBar(view);
		expect(ticks.map((t) => [t.getAttribute("aria-label"), t.style.left])).toEqual([
			["1 comment here", "0%"],
			["1 comment here", "63%"],
		]);
	});

	it("ac-2: a tick opens the thread sheet with its items, without a scrub or a move", async () => {
		view = await openReady();
		const [, later] = await openBar(view);
		await act(async () => {
			later.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
			later.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
		});
		await click(later);
		for (let i = 0; i < 5; i++) await flush();
		const sheet = document.querySelector<HTMLElement>("[role=dialog]");
		expect(sheet?.textContent).toContain("Discussion");
		expect(sheet?.textContent).toContain("later words");
		expect(sheet?.textContent).not.toContain("first words");
		expect(view.container.querySelector(".reader-scrub-bubble")).toBeNull();
		expect(controller()?.word()).toBe(3);
		expect(savedWords()).toEqual([]);
	});

	it("ac-2: closing the thread sheet returns focus to the text", async () => {
		view = await openReady();
		const [first] = await openBar(view);
		first.focus();
		await click(first);
		for (let i = 0; i < 5; i++) await flush();
		const close = [...document.querySelectorAll<HTMLElement>("[role=dialog] a")].find(
			(a) => a.textContent === "Open the whole discussion",
		);
		if (!close) throw new Error("No thread sheet");
		await click(close);
		for (let i = 0; i < 10; i++) await flush();
		const closing = document.querySelector("[role=dialog][data-state=closed]");
		// happy-dom runs no CSS animation; the drawer unmounts, and hands the focus on, at its end.
		await act(async () => {
			closing?.dispatchEvent(
				Object.assign(new Event("animationend"), { animationName: "slideToBottom" }),
			);
		});
		expect(document.querySelector("[role=dialog]")).toBeNull();
		for (let i = 0; i < 3; i++) await flush();
		const host = view.container.querySelector("[data-testid=reader-text]");
		expect(document.activeElement).toBe(host?.querySelector("[tabindex]"));
		await run(() => window.dispatchEvent(new Event("pagehide")));
		expect(controller()?.word(), "the focus lands without a scroll").toBe(3);
		expect(savedWords().filter((w) => w !== 3)).toEqual([]);
	});

	it("ac-3: the discussion, the markers and the live board are asked for this copy's revision", async () => {
		db.getBook.mockResolvedValue({ ...bookRow(3), contentRev: 3 });
		view = await openReady();
		expect(discussion.use).toHaveBeenLastCalledWith(
			"read-1",
			expect.objectContaining({ contentRev: 3 }),
		);
		expect(buddy.live.mock.lastCall?.[0].contentRev).toBe(3);
		expect(buddy.markers.mock.lastCall?.[3]).toBe(3);
	});

	it("LESE-254.2: a marker at the end of each block with items, in scroll and page mode, none in RSVP", async () => {
		view = await openReady();
		// p2w6 is word 30, in the third paragraph, which starts at word 24.
		expect(markers.set.at(-1)).toEqual([
			{ word: 0, count: 1 },
			{ word: 24, count: 1 },
		]);
		view.unmount();
		appearance.paginationStyle = "page";
		markers.set = [];
		view = await openReady();
		expect(markers.set.at(-1)).toHaveLength(2);
		await click(view.getButton("Switch to RSVP reader"));
		for (let i = 0; i < 10; i++) await flush();
		expect(view.container.querySelector("[data-testid=fake-rsvp]")).not.toBeNull();
		expect(markers.set.at(-1), "RSVP shows no text to mark").toEqual([]);
		expect(view.container.querySelectorAll(".reader-discussion-sr")).toHaveLength(0);
	});

	it("LESE-254.2: a marker per paragraph inside a quote or a chapter's section, not one for the wrapper", async () => {
		const paragraph = (i: number) =>
			block("paragraph", { start: starts[i], end: starts[i] + paragraphs[i].length });
		const quote = block(
			"quote",
			{ start: starts[2], end: starts[3] + paragraphs[3].length },
			{ children: [paragraph(2), paragraph(3)] },
		);
		const nested = serializeBookMarkup(markupOf({ blocks: [paragraph(0), paragraph(1), quote] }));
		db.getBookContent.mockResolvedValue({ bookId, content: text, markup: nested });
		discussion.use.mockReturnValue({
			data: {
				items: [sharedHighlight("h2", 30, "later words"), sharedHighlight("h3", 40, "last words")],
				nextUnlockWord: 48,
				furthestWord: 3,
			},
			refetch: vi.fn(),
		});
		view = await openReady();
		expect(markers.set.at(-1)).toEqual([
			{ word: 24, count: 1 },
			{ word: 36, count: 1 },
		]);
		const names = [...view.container.querySelectorAll(".reader-discussion-sr")].map((b) =>
			b.getAttribute("aria-label"),
		);
		expect(names).toEqual([
			"1 comment, at “p2w0 p2w1 p2w2 p2w3 p2w4…”",
			"1 comment, at “p3w0 p3w1 p3w2 p3w3 p3w4…”",
		]);
	});

	it("LESE-254.2: a tap on a marker opens its block's thread and nothing else: no word, no bar, no save", async () => {
		view = await openReady();
		const word = input.targets.at(-1);
		if (!word) throw new Error("no reading surface");
		db.writeReaderPosition.mockClear();
		markers.at = 24;
		await act(async () => {
			word.dispatchEvent(
				new PointerEvent("pointerdown", {
					bubbles: true,
					clientX: 5,
					clientY: 5,
					pointerType: "touch",
				}),
			);
			word.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 5, clientY: 5 }));
		});
		for (let i = 0; i < 5; i++) await flush();
		const sheet = document.querySelector<HTMLElement>("[role=dialog]");
		expect(sheet?.textContent).toContain("later words");
		expect(sheet?.textContent).not.toContain("first words");
		const bar = view.container.querySelector("[data-testid=reader-scrub-bar]");
		expect(bar?.classList.contains("reader-progress-bar--resting"), "no bar cue").toBe(true);
		await run(() => window.dispatchEvent(new Event("pagehide")));
		expect(controller()?.word()).toBe(3);
		expect(savedWords().filter((w) => w !== 3)).toEqual([]);
	});

	it("LESE-254.2: a screen reader or keyboard opens the same thread from the block's button", async () => {
		view = await openReady();
		const buttons = [
			...view.container.querySelectorAll<HTMLButtonElement>(".reader-discussion-sr"),
		];
		expect(buttons.map((b) => b.textContent)).toEqual(["1 comment", "1 comment"]);
		await click(buttons[0]);
		for (let i = 0; i < 5; i++) await flush();
		const sheet = document.querySelector<HTMLElement>("[role=dialog]");
		expect(sheet?.textContent).toContain("first words");
		expect(sheet?.textContent).not.toContain("later words");
		await run(() => window.dispatchEvent(new Event("pagehide")));
		expect(controller()?.word()).toBe(3);
		expect(savedWords().filter((w) => w !== 3)).toEqual([]);
	});

	it("LESE-254: only the blocks whose marker is placed get a button, so the book is not one long tab run", async () => {
		markers.placed = [24];
		view = await openReady();
		const names = [...view.container.querySelectorAll(".reader-discussion-sr")].map((b) =>
			b.getAttribute("aria-label"),
		);
		expect(names).toEqual(["1 comment, at “p2w0 p2w1 p2w2 p2w3 p2w4…”"]);
	});

	it("ac-4: each landed save reaches the discussion's refetch and the paired device", async () => {
		view = await openReady();
		await run(() => controller()?.navigate(42, "jump"));
		await run(() => window.dispatchEvent(new Event("pagehide")));
		expect(savedWords()).toContain(42);
		expect(discussion.refetchAsYouRead).toHaveBeenCalledWith(42);
		expect(discussion.pushPosition).toHaveBeenCalledWith(bookId, 42);
	});
});

describe("Comment and Share from the reader's selection in a buddy read (LESE-254.3)", () => {
	const savedHighlight = {
		id: "hl-1",
		startWord: 0,
		endWord: 1,
		startCharInWord: 0,
		endCharInWord: 0,
		color: "yellow",
		note: "my note",
		text: "p0w0 p0w1",
		createdAt: 1,
		updatedAt: 1,
	};
	/** Selects "p0w0 p0w1", words 0 and 1, as a long-press does. */
	const selectFirstWords = async () => {
		await act(async () => {
			if (!input.books.at(-1)?.select({ start: 0, end: 1 })) throw new Error("not mounted");
		});
		for (let i = 0; i < 10; i++) await flush();
	};
	const toolbar = (r: Rendered) => r.container.querySelector<HTMLElement>("[role=toolbar]");
	const button = (root: ParentNode | null, label: string) =>
		[...(root?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
			(b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
		);
	const dialog = () => document.querySelector<HTMLElement>("[role=dialog]");
	/** A saved highlight's buddy-read share sits in its share sheet (LESE-118.3). */
	const shareInBuddyRead = async (r: Rendered) => {
		await click(button(toolbar(r), "Share") as HTMLElement);
		for (let i = 0; i < 5; i++) await flush();
		await click(button(document, "Share in buddy read") as HTMLElement);
		await act(() => new Promise((done) => setTimeout(done, 600)));
		for (let i = 0; i < 5; i++) await flush();
	};
	const typeInto = async (field: HTMLTextAreaElement, value: string) => {
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
				field,
				value,
			);
			field.dispatchEvent(new Event("input", { bubbles: true }));
		});
	};

	it("ac-1: outside a running buddy read the toolbar offers neither Comment nor Buddy read", async () => {
		buddy.running.mockReturnValue(null);
		db.getHighlightsByBook.mockResolvedValue([{ ...savedHighlight, bookId }] as never);
		view = await openReady();
		await selectFirstWords();
		expect(toolbar(view)?.getAttribute("aria-label")).toBe("Highlight");
		expect(button(toolbar(view), "Buddy read")).toBeUndefined();
		db.getHighlightsByBook.mockResolvedValue([]);
		await click(view.getButton("Delete"));
		await selectFirstWords();
		expect(toolbar(view)?.getAttribute("aria-label")).toBe("Selection");
		expect(button(toolbar(view), "Comment")).toBeUndefined();
		await act(() => commitRemovals());
	});

	it("ac-2, ac-4: Comment ends the selection and posts the passage at its words for this copy's revision, without a save or a move", async () => {
		db.getBook.mockResolvedValue({ ...bookRow(3), contentRev: 2 });
		view = await openReady();
		db.writeReaderPosition.mockClear();
		await selectFirstWords();
		const comment = button(toolbar(view), "Comment");
		if (!comment) throw new Error("no Comment");
		await click(comment);
		for (let i = 0; i < 5; i++) await flush();
		expect(toolbar(view), "the selection ended").toBeNull();
		expect(dialog()?.textContent).toContain("Comment on this passage");
		expect(dialog()?.textContent).toContain('"p0w0 p0w1"');
		const field = dialog()?.querySelector("textarea");
		if (!field) throw new Error("no composer");
		await typeInto(field, "What a start");
		await click(button(dialog(), "Post") as HTMLElement);
		expect(discussion.post).toHaveBeenCalledWith(
			{
				buddyReadId: "read-1",
				anchor: { kind: "range", startWord: 0, startCharInWord: 0, endWord: 1, endCharInWord: 0 },
				body: "What a start",
				contentRev: 2,
			},
			expect.anything(),
		);
		await act(async () => discussion.post.mock.lastCall?.[1].onSuccess());
		for (let i = 0; i < 5; i++) await flush();
		expect(dialog()?.getAttribute("data-state")).not.toBe("open");
		await run(() => window.dispatchEvent(new Event("pagehide")));
		const revised = peekReaderSession(sessionKey(bookId, 2, text.length, markup.length));
		expect(revised?.controller.word()).toBe(3);
		expect(savedWords().filter((w) => w !== 3)).toEqual([]);
	});

	it("ac-3, ac-4: Share on a saved highlight shows its text and note; Share sends it, Cancel leaves it, no move", async () => {
		db.getHighlightsByBook.mockResolvedValue([{ ...savedHighlight, bookId }] as never);
		view = await openReady();
		db.writeReaderPosition.mockClear();
		await selectFirstWords();
		await shareInBuddyRead(view);
		for (let i = 0; i < 5; i++) await flush();
		expect(toolbar(view), "the selection ended").toBeNull();
		expect(dialog()?.textContent).toContain("Share to the buddy read");
		expect(dialog()?.textContent).toContain('"p0w0 p0w1"');
		expect(dialog()?.textContent).toContain("Your note: my note");
		await click(button(dialog(), "Cancel") as HTMLElement);
		for (let i = 0; i < 5; i++) await flush();
		expect(discussion.share).not.toHaveBeenCalled();
		expect(db.updateHighlight).not.toHaveBeenCalled();
		expect(db.deleteHighlight).not.toHaveBeenCalled();

		await selectFirstWords();
		await shareInBuddyRead(view);
		for (let i = 0; i < 5; i++) await flush();
		const sheet = [...document.querySelectorAll<HTMLElement>("[role=dialog]")].at(-1) ?? null;
		await click(button(sheet, "Share") as HTMLElement);
		expect(discussion.share).toHaveBeenCalledWith(
			{ highlight: expect.objectContaining({ id: "hl-1", note: "my note" }), text: "p0w0 p0w1" },
			expect.anything(),
		);
		await run(() => window.dispatchEvent(new Event("pagehide")));
		expect(controller()?.word()).toBe(3);
		expect(savedWords().filter((w) => w !== 3)).toEqual([]);
	});

	it("ac-3: Share shows once a new highlight is stored, though the read back misses the row", async () => {
		db.getHighlightsByBook.mockResolvedValue([]);
		view = await openReady();
		await selectFirstWords();
		await click(button(toolbar(view), "Highlight") as HTMLElement);
		for (let i = 0; i < 5; i++) await flush();
		expect(db.addHighlight).toHaveBeenCalledWith(
			expect.objectContaining({ bookId, startWord: 0, endWord: 1, text: "p0w0 p0w1" }),
			expect.anything(),
		);
		await shareInBuddyRead(view);
		for (let i = 0; i < 5; i++) await flush();
		const sheet = [...document.querySelectorAll<HTMLElement>("[role=dialog]")].at(-1) ?? null;
		await click(button(sheet, "Share") as HTMLElement);
		const id = db.addHighlight.mock.lastCall?.[0]?.id;
		expect(discussion.share).toHaveBeenCalledWith(
			{ highlight: expect.objectContaining({ id }), text: "p0w0 p0w1" },
			expect.anything(),
		);
	});
});
