import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../../test/render";

const settings = vi.hoisted(() => ({
	current: { readerStatusLine: false, readerStatusItems: "page,percent,chapterLeft,clock" },
}));
const theme = vi.hoisted(() => ({ isEinkMode: false }));
const save = vi.hoisted(() => vi.fn());
vi.mock("@/services/db/hooks", () => ({
	queryHooks: {
		useSettings: () => ({ data: settings.current }),
		useSaveSettings: () => ({ mutate: save }),
		useStatsSpeedModel: () => ({ data: undefined }),
	},
}));
vi.mock("@/contexts/theme-context", () => ({ useTheme: () => theme }));
vi.mock("../../scrub-bar", () => ({
	ScrubBar: ({ isResting }: { isResting: boolean }) => (
		<div data-testid="bar" data-resting={isResting} />
	),
}));

const { ChromeFrame } = await import("../../chrome-frame");
const { ReaderNav } = await import("../../reader-nav");
const { WithTextStatus, usePageStatusLine } = await import("../status-slot");

const chapters = [{ title: "One", startWord: 0 }];
const pagesIn = vi.fn((): { page: number; pages: number } | null => ({ page: 2, pages: 5 }));

function TextReader({
	word,
	canRest = true,
	isShown = true,
}: {
	word: number | null;
	canRest?: boolean;
	isShown?: boolean;
}) {
	return (
		<ChromeFrame
			fullscreen={null}
			header={null}
			canRest={canRest}
			columnPx={600}
			strip={null}
			bars={
				<WithTextStatus
					book={{ id: "b", wordCount: 1000 }}
					outline={{ wordCount: 1000, chapters }}
					viewWord={word}
					view={{ pagesIn }}
					isShown={isShown}
					nav={<div data-testid="bar" />}
				/>
			}
		>
			<div data-testid="book" />
		</ChromeFrame>
	);
}

function PageReader({ page }: { page: number }) {
	const status = usePageStatusLine({
		page,
		pageCount: 10,
		position: page * 10,
		outline: { wordCount: 100, chapters: [{ title: "Intro", startWord: 0 }] },
		pageOf: (position) => Math.floor(position / 10),
		column: 600,
	});
	return (
		<ChromeFrame fullscreen={null} header={null} canRest columnPx={600} strip={null} bars={null}>
			<div data-testid="book" />
			{status}
		</ChromeFrame>
	);
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	settings.current = {
		readerStatusLine: false,
		readerStatusItems: "page,percent,chapterLeft,clock",
	};
	theme.isEinkMode = false;
	save.mockClear();
	pagesIn.mockReset();
	pagesIn.mockImplementation(() => ({ page: 2, pages: 5 }));
	vi.useRealTimers();
	Reflect.deleteProperty(navigator, "getBattery");
});

/** The frame's `.reader-nav-room:has(.reader-status-room)` rule makes the room. */
const statusRoom = () => view?.container.querySelector(".reader-nav-room .reader-status-room");
const line = () => view?.container.querySelector("[data-testid=reader-status-line]");
const book = () => view?.container.querySelector("[data-testid=book]");

describe("the status line in the frame", () => {
	it("off, the frame is as before: no line and no room for one (AC-4)", async () => {
		view = await render(<TextReader word={100} />);
		expect(line()).toBeNull();
		expect(statusRoom()).toBeNull();
		expect(pagesIn).not.toHaveBeenCalled();
	});

	it("on, shows the chosen facts in a room of its own while the bars rest (AC-1)", async () => {
		settings.current = { ...settings.current, readerStatusLine: true };
		view = await render(<TextReader word={100} />);
		expect(statusRoom()).not.toBeNull();
		expect(line()?.textContent).toContain("2 of 5 in chapter · 10%");
		expect(line()?.textContent).toContain("3 pages left in chapter");
		expect(line()?.textContent).not.toContain("One");
	});

	it("toggling and changing an item keep the book's view mounted and save nothing (AC-3)", async () => {
		view = await render(<TextReader word={100} />);
		const shown = book();
		settings.current = { ...settings.current, readerStatusLine: true };
		await view.rerender(<TextReader word={100} />);
		settings.current = { ...settings.current, readerStatusItems: "chapterTitle" };
		await view.rerender(<TextReader word={100} />);
		expect(line()?.textContent).toBe("One");
		settings.current = { ...settings.current, readerStatusLine: false };
		await view.rerender(<TextReader word={100} />);
		expect(book()).toBe(shown);
		expect(save).not.toHaveBeenCalled();
	});

	it("keeps what it shows while the screen on show is not yet the word's, as right after a turn", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		settings.current = { ...settings.current, readerStatusLine: true };
		view = await render(<TextReader word={100} />);
		expect(line()?.textContent).toContain("2 of 5 in chapter");
		pagesIn.mockReturnValue(null);
		await act(async () => {
			vi.advanceTimersByTime(600);
		});
		expect(line()?.textContent).toContain("2 of 5 in chapter");
		expect(line()?.textContent).not.toContain("min");
		pagesIn.mockReturnValue({ page: 3, pages: 5 });
		await act(async () => {
			vi.advanceTimersByTime(300);
		});
		expect(line()?.textContent).toContain("3 of 5 in chapter");
	});

	it("keeps its room before the view tells a word, so the book is laid out once", async () => {
		settings.current = { ...settings.current, readerStatusLine: true };
		view = await render(<TextReader word={null} />);
		expect(statusRoom()).not.toBeNull();
		expect(line()?.textContent).not.toContain("%");
		expect(pagesIn).not.toHaveBeenCalled();
	});

	it("shows in RSVP nowhere", async () => {
		settings.current = { ...settings.current, readerStatusLine: true };
		view = await render(<TextReader word={100} canRest={false} isShown={false} />);
		expect(line()).toBeNull();
	});

	it("shows in several columns in its own row above the open bar (AC-4)", async () => {
		settings.current = { ...settings.current, readerStatusLine: true };
		view = await render(<TextReader word={100} canRest={false} />);
		const room = view.container.querySelector(".reader-status-room");
		expect(room?.nextElementSibling?.getAttribute("data-testid")).toBe("bar");
		expect(view.container.querySelector(".reader-nav-room")).toBeNull();
		expect(line()?.textContent).toContain("2 of 5 in chapter");
	});

	it("follows a page turn in a page view, counting pages (AC-2)", async () => {
		settings.current = { ...settings.current, readerStatusLine: true };
		view = await render(<PageReader page={2} />);
		expect(line()?.textContent).toContain("Page 3 of 10 · 30%");
		expect(line()?.textContent).toContain("7 pages left in chapter");
		await view.rerender(<PageReader page={3} />);
		expect(line()?.textContent).toContain("Page 4 of 10 · 40%");
		expect(line()?.textContent).not.toContain("min");
	});
});

describe("the reader's bar", () => {
	function Nav({ canRest, showsStatus = canRest }: { canRest: boolean; showsStatus?: boolean }) {
		const props = {
			book: { id: "b" },
			outline: { wordCount: 1000, chapters, blockStarts: [] },
			viewWord: 100,
			view: { onBarCue: () => () => {}, pagesIn },
			canRest,
			showsStatus,
		} as unknown as Parameters<typeof ReaderNav>[0];
		return <ReaderNav {...props} />;
	}

	it("puts the line before the resting bar, and none where the bar cannot rest", async () => {
		settings.current = { ...settings.current, readerStatusLine: true };
		view = await render(<Nav canRest />);
		const bar = view.container.querySelector("[data-testid=bar]");
		expect(line()?.closest(".reader-status-room")?.nextElementSibling).toBe(bar);
		expect(line()?.textContent).toContain("2 of 5 in chapter");
		await view.rerender(<Nav canRest={false} />);
		expect(line()).toBeNull();
		expect(view.container.querySelector("[data-testid=bar]")).toBe(bar);
		await view.rerender(<Nav canRest={false} showsStatus />);
		expect(line()?.closest(".reader-status-room")?.nextElementSibling).toBe(bar);
	});
});

describe("the room", () => {
	it("is the line's height on top of the resting bar's, only while the line is there", () => {
		const css = readFileSync(
			resolve(import.meta.dirname, "../../../../theme/monochrome.css"),
			"utf8",
		);
		const rule = css.match(/\.reader-nav-room:has\(\.reader-status-room\) \{([^}]*)\}/)?.[1];
		expect(rule).toContain("--reader-status-room: var(--reader-status-h)");
		expect(css).toMatch(
			/\.reader-nav-room \{[^}]*--reader-status-room: 0px;[^}]*padding-bottom: calc\([^;]*var\(--reader-status-room\)/,
		);
		expect(css).toMatch(/\.reader-status-room \{[^}]*height: var\(--reader-status-h, 1\.25rem\)/);
		// Only over a resting bar does the line lie over the room; in the flow it takes its own row.
		expect(css).toMatch(/\.reader-status-room \{[^}]*position: relative/);
		expect(css).toMatch(/\.reader-nav-room \.reader-status-room \{[^}]*position: absolute/);
	});
});

describe("the clock and battery", () => {
	const clockOf = () => line()?.querySelector(".justify-center")?.textContent ?? "";

	it("on e-ink change only with a turn", async () => {
		vi.useFakeTimers({
			toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
		});
		vi.setSystemTime(new Date(2026, 10, 28, 9, 0, 0));
		theme.isEinkMode = true;
		settings.current = { readerStatusLine: true, readerStatusItems: "clock" };
		view = await render(<TextReader word={100} />);
		const first = clockOf();
		await act(async () => {
			vi.advanceTimersByTime(5 * 60_000);
		});
		expect(clockOf()).toBe(first);
		await view.rerender(<TextReader word={300} />);
		expect(clockOf()).not.toBe(first);
	});

	it("elsewhere tick each minute", async () => {
		vi.useFakeTimers({
			toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
		});
		vi.setSystemTime(new Date(2026, 10, 28, 9, 0, 30));
		settings.current = { readerStatusLine: true, readerStatusItems: "clock" };
		view = await render(<TextReader word={100} />);
		const first = clockOf();
		await act(async () => {
			vi.advanceTimersByTime(60_000);
		});
		expect(clockOf()).not.toBe(first);
	});

	it("shows the charge where the WebView tells it, and nothing where it does not", async () => {
		settings.current = { readerStatusLine: true, readerStatusItems: "battery" };
		view = await render(<TextReader word={100} />);
		expect(clockOf()).toBe("");
		view.unmount();
		Object.defineProperty(navigator, "getBattery", {
			configurable: true,
			value: () => Promise.resolve(Object.assign(new EventTarget(), { level: 0.8 })),
		});
		view = await render(<TextReader word={100} />);
		await act(async () => {});
		expect(clockOf()).toBe("80%");
	});
});
