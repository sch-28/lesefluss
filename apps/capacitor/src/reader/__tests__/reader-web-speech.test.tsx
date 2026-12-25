import { serializeBookMarkup, WordIndex } from "@lesefluss/core";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, flush, type Rendered, render } from "../../test/render";
import { block, markupOf } from "../dom/__tests__/fixture";

type FakeUtterance = {
	text: string;
	onstart: (() => void) | null;
	onboundary: ((e: { name?: string; charIndex: number }) => void) | null;
	onend: (() => void) | null;
	onerror: ((e: { error: string }) => void) | null;
};

// Before any import: the tts service picks its engine when it loads. The
// highlight registry stands in for the Custom Highlight API happy-dom lacks.
const speech = vi.hoisted(() => {
	const spoken: FakeUtterance[] = [];
	const synth = {
		speak: (u: FakeUtterance) => spoken.push(u),
		cancel: () => spoken.at(-1)?.onerror?.({ error: "interrupted" }),
		pause: () => {},
		resume: () => {},
		getVoices: () => [{ voiceURI: "en", name: "English", lang: "en-US", localService: true }],
		addEventListener: () => {},
		removeEventListener: () => {},
		speaking: false,
		paused: false,
	};
	Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
	(window as unknown as Record<string, unknown>).SpeechSynthesisUtterance = function (
		this: FakeUtterance,
		text: string,
	) {
		this.text = text;
	};
	const highlights = new Map<string, Set<Range>>();
	(globalThis as unknown as Record<string, unknown>).Highlight = class extends Set<Range> {
		priority = 0;
	};
	const css = globalThis.CSS;
	Object.defineProperty(globalThis, "CSS", {
		value: { escape: css?.escape, supports: css?.supports, highlights },
		configurable: true,
	});
	return { spoken, highlights };
});

const db = vi.hoisted(() => ({
	updateBook: vi.fn(),
	getBook: vi.fn(),
	getBookContent: vi.fn(),
	loadBookWordIndex: vi.fn(),
	getSettings: vi.fn(),
	getBookImageData: vi.fn(),
	getHighlights: vi.fn(async () => []),
	getHighlightsByBook: vi.fn(async () => []),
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
const mini = vi.hoisted(() => ({
	options: null as null | Record<string, (...args: never[]) => unknown>,
	state: { isAttached: false, isPlaying: false },
	takeover: vi.fn(),
}));

vi.mock("@/contexts/sync-context-value", () => ({ useSyncContext: () => ({ isLoggedIn: false }) }));
vi.mock("@/contexts/theme-context", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useTheme: () => ({ theme: "light", customThemes: [], systemThemes: [] }),
}));
vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({ title, right }: { title: string; right?: React.ReactNode }) => (
		<header>
			<h1>{title}</h1>
			{right}
		</header>
	),
}));
vi.mock("@/services/db/queries", () => ({ queries: db }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRouter: () => ({ navigate: vi.fn() }),
}));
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
vi.mock("@/pages/mini/use-mini-follow", () => ({
	useMiniFollow: (options: Record<string, (...args: never[]) => unknown>) => {
		mini.options = options;
		return { ...mini.state, takeover: mini.takeover, isPlayingNow: () => mini.state.isPlaying };
	},
}));

const { IS_READ_ALOUD_SUPPORTED } = await import("@/services/tts");
const { default: ReaderShell } = await import("../shell/reader-shell");
const { peekReaderSession, sessionKey } = await import("../shell/reader-session");

const one = "Chapter one opens here.";
const two = "Chapter two goes on.";
const text = `${one}\n\n${two}`;
const markup = serializeBookMarkup(
	markupOf({
		blocks: [
			block("paragraph", { start: 0, end: one.length }),
			block("paragraph", { start: one.length + 2, end: text.length }),
		],
	}),
);
let bookCounter = 0;
let bookId = "";

beforeEach(() => {
	bookId = `speech-${++bookCounter}`;
	speech.spoken.length = 0;
	db.getBook.mockResolvedValue({
		id: bookId,
		title: "Two Paragraphs",
		wordPosition: 0,
		updatedAt: 1,
		lastRead: 1,
		contentRev: 1,
		seriesId: null,
	});
	db.getBookContent.mockResolvedValue({ bookId, content: text, markup });
	db.loadBookWordIndex.mockResolvedValue(WordIndex.build(text));
	db.getSettings.mockResolvedValue({ readerFontFamily: "sans" });
	mini.options = null;
	mini.state = { isAttached: false, isPlaying: false };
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
const controller = () =>
	peekReaderSession(sessionKey(bookId, 1, text.length, markup.length))?.controller;
const activeText = () =>
	[...(speech.highlights.get("lf-active") ?? [])].map((r) => r.toString()).join(" ");
const savedWords = () =>
	(db.writeReaderPosition.mock.calls as unknown as [string, { wordPosition: number }][]).map(
		([, row]) => row.wordPosition,
	);
/** The browser reaching a word: its char index within the utterance speaking it. */
async function boundary(word: string) {
	const utterance = speech.spoken.find((u) => u.text.includes(word));
	if (!utterance) throw new Error(`no utterance speaks ${word}`);
	await act(async () => {
		utterance.onboundary?.({ name: "word", charIndex: utterance.text.indexOf(word) });
	});
	await settle(view as Rendered);
}

describe("browser read aloud", () => {
	it("speaks through Web Speech, follows the spoken word and saves the last one spoken", async () => {
		expect(IS_READ_ALOUD_SUPPORTED).toBe(true);
		view = await settle(await render(<ReaderShell id={bookId} />));
		await click(view.getButton("Listen"));
		await settle(view);
		expect(speech.spoken.length).toBeGreaterThan(0);
		await act(async () => speech.spoken[0].onstart?.());
		expect(controller()?.playback()).toBe("voice");

		await boundary("opens");
		expect(controller()?.word()).toBe(2);
		expect(activeText()).toBe("opens");
		await act(async () => speech.spoken[0].onend?.());
		await settle(view);
		await boundary("goes");
		expect(controller()?.word()).toBe(6);
		expect(activeText()).toBe("goes");

		view.unmount();
		view = undefined;
		await flush();
		expect(savedWords().at(-1)).toBe(6);
	});

	it("taking over from a playing Quick RSVP window, the voice starts at the window's newest word", async () => {
		mini.state = { isAttached: true, isPlaying: true };
		view = await settle(await render(<ReaderShell id={bookId} />));
		await act(async () => {
			mini.options?.onSave(1 as never, true as never);
			mini.options?.onShown(5 as never);
		});
		await settle(view);
		await click(view.getButton("Listen"));
		await settle(view);
		expect(speech.spoken[0]?.text).not.toContain("opens");
		expect(speech.spoken[0]?.text).toContain("two goes");
		expect(controller()?.word()).toBe(5);
		expect(savedWords()).toContain(5);
	});

	it("resumed after a Quick RSVP window played on, the voice reads on from the window's newest word", async () => {
		mini.state = { isAttached: true, isPlaying: false };
		view = await settle(await render(<ReaderShell id={bookId} />));
		await click(view.getButton("Listen"));
		await settle(view);
		await act(async () => speech.spoken[0].onstart?.());
		await click(view.getButton("Pause listening"));
		await settle(view);
		mini.state = { isAttached: true, isPlaying: true };
		await act(async () => {
			mini.options?.onSave(1 as never, true as never);
			mini.options?.onShown(5 as never);
		});
		await settle(view);
		speech.spoken.length = 0;
		await click(view.getButton("Resume listening"));
		await settle(view);
		expect(controller()?.word()).toBe(5);
		expect(savedWords()).toContain(5);
		expect(speech.spoken.at(-1)?.text).toContain("two goes");
	});
});
