import { serializeBookMarkup, textOffset, WordIndex, wordPos } from "@lesefluss/core";
import type React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, flush, type Rendered, render } from "../../test/render";
import { block, markupOf } from "../dom/__tests__/fixture";

const route = vi.hoisted(() => ({ id: "" }));
const db = vi.hoisted(() => ({
	updateBook: vi.fn(),
	writeReaderPosition: vi.fn(async () => ({ isWritten: true })),
	getBook: vi.fn(),
	getBookContent: vi.fn(),
	loadBookWordIndex: vi.fn(),
	getSettings: vi.fn(),
	getBookImageData: vi.fn(),
	getHighlights: vi.fn(async () => []),
	addHighlight: vi.fn(async () => {}),
	getSeries: vi.fn(async () => ({ id: "serial-1", title: "A Serial", provider: "royalroad" })),
	getSeriesChapterCounts: vi.fn(async () => new Map([["serial-1", 5]])),
	getSeriesChapters: vi.fn(async () => []),
	parseChapters: (raw: string | null) => (raw ? JSON.parse(raw) : []),
	parseLinkRanges: (raw: string | null) => (raw ? JSON.parse(raw) : []),
	parseImageAnchors: (raw: string | null) => (raw ? JSON.parse(raw) : []),
}));
const upgrade = vi.hoisted(() => ({ wants: vi.fn(() => false), run: vi.fn(async () => {}) }));
const appearance = vi.hoisted(() => ({
	paginationStyle: "scroll" as const,
	pageTurnAnimation: true,
	fontSize: 18,
	margin: 16,
	columns: "auto",
	textWidth: "medium",
	setPaginationStyle: vi.fn(),
	adjustFontSize: vi.fn(),
	volumeKeys: { enabled: false, invert: false },
	isEinkMode: false,
	showActiveWordUnderline: true,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	createFileRoute: () => (options: unknown) => ({
		options,
		useParams: () => ({ id: route.id }),
		useSearch: () => ({}),
		useNavigate: () => vi.fn(),
	}),
	useRouter: () => ({ navigate: vi.fn(), history: { back: vi.fn() } }),
	useNavigate: () => vi.fn(),
}));
vi.mock("@/pages/reader", () => ({
	default: () => <div data-testid="legacy-reader" />,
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
vi.mock("@lesefluss/ui/drawer", async (importOriginal) => ({
	...(await importOriginal<object>()),
	...(await import("../../test/overlay-mocks")).drawerModule,
}));
vi.mock("@/contexts/sync-context-value", () => ({
	useSyncContext: () => ({ isLoggedIn: false, isSyncing: false }),
}));
vi.mock("@/contexts/theme-context", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useTheme: () => ({ theme: "light" }),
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
vi.mock("@/services/book-upgrade", async (importOriginal) => ({
	...(await importOriginal<object>()),
	wantsUpgradeOnOpen: upgrade.wants,
	upgradeOnOpen: upgrade.run,
}));
vi.mock("@/services/originals", async (importOriginal) => ({
	...(await importOriginal<object>()),
	openOriginal: async () => ({ size: 1000, read: async () => new Uint8Array() }),
}));

const ReaderRoute = (
	(await import("@/routes/tabs/reader.$id")).Route as unknown as {
		options: { component: React.FC & { preload?: () => Promise<void> } };
	}
).options.component;
await ReaderRoute.preload?.();
const { clearRetiredReaderKeys } = await import("@/services/retired-reader-keys");
const { peekReaderSession, sessionKey } = await import("../shell/reader-session");
const { queryClient } = await import("@/services/query-client");
const { allCommands } = await import("@/commands/registry");
const { UPGRADE_DELAY_MS } = await import("@/pages/reader/use-upgrade-on-open");

const one = "Chapter one opens here.";
const two = "Chapter two goes on to its last word.";
const text = `${one}\n\n${two}`;
const words = WordIndex.build(text);
const lastWord = words.wordCount - 1;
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

/** What a classic reader left behind: Labs off, the book set to classic, and a flag that sends every book there. */
function storeClassicChoice(id: string) {
	localStorage.setItem("lesefluss:labs-unlocked", "1");
	localStorage.setItem("lesefluss:labs-new-reader", "0");
	localStorage.setItem(`lesefluss:reader-choice:${id}`, "legacy");
	localStorage.setItem(
		"lesefluss:reader-flags",
		JSON.stringify({
			v: 1,
			readerDefault: "legacy",
			legacy: { contentHashes: [], originKeyPrefixes: [""] },
		}),
	);
}

type Shape = {
	name: string;
	wordPosition: number;
	row?: Record<string, unknown>;
	content?: { markup: string | null };
	before?: (id: string) => void;
	wantsUpgrade?: boolean;
	upgradeRun?: () => Promise<void>;
};

const SHAPES: Shape[] = [
	{ name: "a book read in the classic reader, current format", wordPosition: 5 },
	{
		name: "an older import the classic reader read, before the format upgrade, which then runs",
		wordPosition: 6,
		content: { markup: null },
		wantsUpgrade: true,
	},
	{
		name: "a book mid-upgrade: the upgrade has started and not finished",
		wordPosition: 6,
		wantsUpgrade: true,
		upgradeRun: () => new Promise<void>(() => {}),
	},
	{
		name: "a web serial chapter",
		wordPosition: 9,
		row: {
			seriesId: "serial-1",
			chapterIndex: 3,
			chapterStatus: "fetched",
			originKey: "serial:https://example.org/c3",
		},
	},
	{
		name: "a PDF read as text",
		wordPosition: 5,
		row: { fileFormat: "pdf", filePath: "books/flip.pdf", wordCount: words.wordCount },
		before: (id) =>
			localStorage.setItem(`lesefluss:reader-view:${id}`, JSON.stringify({ view: "text" })),
	},
	{ name: "a book saved at its very last word", wordPosition: lastWord },
];

let counter = 0;
let view: Rendered | undefined;

beforeEach(() => {
	localStorage.clear();
	queryClient.clear();
	route.id = `flip-${++counter}`;
	db.getSettings.mockResolvedValue({ readerFontFamily: "sans", readerFontSize: 18 });
	db.loadBookWordIndex.mockResolvedValue(words);
});

afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.clearAllMocks();
	upgrade.wants.mockReturnValue(false);
	upgrade.run.mockImplementation(async () => {});
});

async function settle(r: Rendered): Promise<Rendered> {
	const deadline = Date.now() + 15_000;
	while (Date.now() < deadline && !r.container.querySelector(".lf-section")) {
		await flush();
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	for (let i = 0; i < 20; i++) await flush();
	return r;
}

const wordAt = (index: number) => words.wordAt(wordPos(index)).word;

describe("the reader flip (LESE-302.6)", () => {
	it.each(
		SHAPES,
	)("$name opens in the new reader at its saved word, with nothing written on open or leave", async (shape) => {
		const id = route.id;
		storeClassicChoice(id);
		shape.before?.(id);
		upgrade.wants.mockReturnValue(shape.wantsUpgrade ?? false);
		if (shape.upgradeRun) upgrade.run.mockImplementation(shape.upgradeRun);
		const content = { bookId: id, content: text, markup, ...shape.content };
		db.getBook.mockResolvedValue({
			id,
			title: "A Book",
			wordPosition: shape.wordPosition,
			updatedAt: 1,
			lastRead: 1,
			contentRev: 1,
			seriesId: null,
			...shape.row,
		});
		db.getBookContent.mockResolvedValue(content);

		clearRetiredReaderKeys();
		const timers = vi.spyOn(globalThis, "setTimeout");
		const r = await settle(await render(<ReaderRoute />));
		view = r;
		if (shape.wantsUpgrade) {
			const start = timers.mock.calls.find(([, delay]) => delay === UPGRADE_DELAY_MS);
			await act(async () => (start?.[0] as () => void)());
			expect(upgrade.run).toHaveBeenCalledWith(
				expect.objectContaining({ id }),
				expect.any(AbortSignal),
			);
			for (let i = 0; i < 10; i++) await flush();
		}
		timers.mockRestore();

		expect(r.container.querySelector("[data-testid=legacy-reader]")).toBeNull();
		expect(r.container.querySelector("[data-testid=labs-reader-text]")).not.toBeNull();
		const session = peekReaderSession(sessionKey(id, 1, text.length, content.markup?.length ?? 0));
		expect(session?.controller.word()).toBe(shape.wordPosition);
		expect(r.container.querySelector(".lf-section")?.textContent).toContain(
			wordAt(shape.wordPosition),
		);
		// With chapters, only the saved word's chapter is drawn.
		if (content.markup)
			expect(r.container.querySelector(".lf-section")?.textContent).not.toContain("opens here");
		expect(r.text()).not.toContain("could not be loaded");
		expect(allCommands().some((c) => c.scope === "reader")).toBe(true);
		expect(allCommands().filter((c) => /classic/i.test(`${c.id} ${c.title}`))).toEqual([]);
		await click(r.getButton("More actions"));
		for (let i = 0; i < 5; i++) await flush();
		const labels = [...document.querySelectorAll("button, [role=menuitem]")].map(
			(b) => b.textContent ?? "",
		);
		expect(labels.some((l) => l.includes("Book details"))).toBe(true);
		expect(labels.some((l) => /classic/i.test(l))).toBe(false);

		r.unmount();
		view = undefined;
		await act(async () => void window.dispatchEvent(new Event("pagehide")));
		for (let i = 0; i < 10; i++) await flush();
		expect(db.writeReaderPosition).not.toHaveBeenCalled();
		expect(db.updateBook).not.toHaveBeenCalled();
		expect(localStorage.getItem(`lesefluss:reader-choice:${id}`)).toBeNull();
		expect(localStorage.getItem("lesefluss:labs-new-reader")).toBeNull();
		expect(localStorage.getItem("lesefluss:reader-flags")).toBeNull();
	}, 30_000);
});
