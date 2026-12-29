import { Popover, PopoverAnchor, PopoverContent } from "@lesefluss/ui/popover";
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionSheetProps } from "@/components/action-sheet";
import type { Book } from "@/services/db/schema";
import { click, type Rendered, render } from "@/test/render";
import type { PageDrawing } from "../../pages/marks/page-drawing";
import type { ReaderAmbience } from "../ambience-context";
import type { HeaderProps } from "../reader-header";
import type { WordControls } from "../word-actions";

const row = vi.hoisted(() => ({
	px: 0,
	settings: undefined as { ambienceMix: string; ambienceOn: boolean } | undefined,
	isVoiceOn: false,
}));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ navigate: () => {} }) }));
vi.mock("@/hooks/use-element-width", () => ({ useElementWidth: () => row.px }));
vi.mock("@/services/tts", () => ({ IS_READ_ALOUD_SUPPORTED: true }));
vi.mock("@/contexts/theme-context", () => ({ useTheme: () => ({ isEinkMode: false }) }));
vi.mock("@/services/db/hooks", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/services/db/hooks")>();
	return {
		...actual,
		queryHooks: {
			...actual.queryHooks,
			useSeries: () => ({ data: undefined }),
			useSettings: () => ({ data: row.settings }),
		},
	};
});
vi.mock("@/services/ambience/ambience", () => {
	const heard = { statuses: { rain: "playing", cafe: "playing" }, isVoiceOn: false };
	const silent = { statuses: {}, isVoiceOn: true };
	return {
		ambience: { subscribe: () => () => {}, state: () => (row.isVoiceOn ? silent : heard) },
	};
});
vi.mock("@/hooks/use-media-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/hooks/use-media-query")>()),
	useMediaQuery: () => false,
}));
vi.mock("@/components/action-sheet", () => ({
	ActionSheet: ({ open, items }: ActionSheetProps) =>
		open && (
			<div data-testid="sheet">
				{items.map(({ label, separated }) => (
					<button key={label} type="button" data-separated={separated || undefined}>
						{label}
					</button>
				))}
			</div>
		),
}));
vi.mock("@/pages/reader/appearance-popover", () => ({
	default: ({ anchor }: { anchor: ReactNode }) => (
		<Popover open>
			<PopoverAnchor asChild>{anchor}</PopoverAnchor>
			<PopoverContent data-testid="panel" />
		</Popover>
	),
}));

const { ManageBookContext } = await import("@/contexts/manage-book-context");
const { AmbienceContext } = await import("../ambience-context");
const { ReaderHeader } = await import("../reader-header");
const { LoadingHeader } = await import("../reader-opening");

const noop = () => {};
const wordControls = (rsvp: object | null = null) =>
	({
		playback: {
			voice: { status: "off", toggle: noop, stop: noop },
			rsvp,
			enterRsvp: noop,
			exitRsvp: noop,
			autoScroll: { status: "off", canStart: false },
		},
		bookmark: { isOnScreen: false, toggle: noop },
		quickRsvp: { isAttached: false, open: noop },
		onSearch: noop,
	}) as unknown as WordControls;

const BASE: HeaderProps = {
	book: { id: "b", title: "A Book", positionUnit: "word" } as Book,
	isReady: true,
	words: null,
	fullscreen: null,
	appearance: { isOpen: false, setOpen: noop },
	onContents: noop,
	columnPx: 2000,
	chapterNav: null,
	onBack: noop,
};
const text: HeaderProps = { ...BASE, words: wordControls() };
const comic: HeaderProps = {
	...BASE,
	book: { ...BASE.book, positionUnit: "page" } as Book,
	pageBookmark: { isOnScreen: false, toggle: noop },
	drawing: { isOn: false, start: noop } as unknown as PageDrawing,
};
const buddyComic: HeaderProps = {
	...comic,
	pageComment: { isPlacing: false, toggle: noop, isReady: true },
};
const pdf: HeaderProps = { ...comic, book: BASE.book, onSearch: noop };
const nav = { hasPrev: true, hasNext: true, onPrev: noop, onNext: noop };
const serial: HeaderProps = {
	...text,
	book: { ...BASE.book, seriesId: "s" } as Book,
	chapterNav: nav,
};

const AA = "Appearance";
const RSVP = "Switch to RSVP reader";
const CONTENTS = "Contents and annotations";
const SEARCH = "Search in book";
const AMBIENCE = "Ambient sound";
const DRAW = "Draw on pages";
const COMMENT = "Comment on a spot";
const TEXT_LIST = [AA, RSVP, CONTENTS, "Bookmark", "Listen", SEARCH, AMBIENCE];
const KINDS = {
	text: { props: text, list: TEXT_LIST },
	serial: { props: serial, list: TEXT_LIST },
	comic: { props: comic, list: [AA, DRAW, CONTENTS, "Bookmark", AMBIENCE] },
	"buddy read comic": {
		props: buddyComic,
		list: [AA, DRAW, COMMENT, CONTENTS, "Bookmark", AMBIENCE],
	},
	"PDF pages": { props: pdf, list: [AA, DRAW, CONTENTS, "Bookmark", SEARCH, AMBIENCE] },
};
type Kind = keyof typeof KINDS;
const KIND_NAMES = Object.keys(KINDS) as Kind[];
const WIDTHS = [320, 360, 390, 448, 600, 900];

let view: Rendered | undefined;
beforeEach(() => {
	row.px = 0;
	row.settings = undefined;
	row.isVoiceOn = false;
});
afterEach(() => {
	view?.unmount();
	view = undefined;
	document.documentElement.style.fontSize = "";
});

const openMixer = vi.fn();
const ambienceContext: ReaderAmbience = { isMixerOpen: false, openMixer };
const header = (props: HeaderProps) => (
	<ManageBookContext.Provider value={noop}>
		<AmbienceContext.Provider value={ambienceContext}>
			<ReaderHeader {...props} />
		</AmbienceContext.Provider>
	</ManageBookContext.Provider>
);
const playRain = () => {
	row.settings = {
		ambienceMix: JSON.stringify({ master: 0.5, layers: { rain: 0.5, cafe: 0.3 } }),
		ambienceOn: true,
	};
};
const show = async (props: HeaderProps, px: number) => {
	row.px = px;
	view?.unmount();
	view = await render(header(props));
};
const names = () =>
	[...(view?.container.querySelectorAll("header button") ?? [])].map(
		(button) => button.getAttribute("aria-label") ?? "",
	);
/** The list's icons, the first beside ⋯. */
const icons = () =>
	[...(view?.container.querySelectorAll("header [data-reader-action]") ?? [])]
		.map((button) => button.getAttribute("aria-label") ?? "")
		.reverse();
async function menuRows() {
	await click(view?.getButton("More actions") as HTMLElement);
	return [...document.querySelectorAll("[data-testid=sheet] button")].map((item) =>
		(item.textContent ?? "").trim(),
	);
}
/** The rows of ⋯, split where a rule is drawn. */
async function menuGroups() {
	await menuRows();
	const groups: string[][] = [[]];
	for (const item of document.querySelectorAll<HTMLElement>("[data-testid=sheet] button")) {
		if (item.dataset.separated) groups.push([]);
		groups.at(-1)?.push(item.textContent ?? "");
	}
	return groups;
}
const isTitleShown = () => !view?.container.querySelector("h1")?.classList.contains("sr-only");

describe("the reader header and ⋯ share one list (LESE-440.3)", () => {
	const cases = KIND_NAMES.flatMap((kind) => WIDTHS.map((px) => [kind, px] as const));
	it.each(cases)("%s at %ipx: each action once, in list order (ac-1)", async (kind, px) => {
		const { props, list } = KINDS[kind];
		await show(props, px);
		const inHeader = icons();
		const inMenu = (await menuRows()).map((name) => (name === "Bookmark here" ? "Bookmark" : name));
		const folded = list.slice(inHeader.length);
		expect([...inHeader, ...inMenu.slice(0, folded.length)]).toEqual(list);
		const rest = inMenu.slice(folded.length);
		for (const name of list) expect(rest, name).not.toContain(name);
		expect(new Set(inMenu).size).toBe(inMenu.length);
	});

	it.each([
		[320, 2],
		[360, 3],
		[390, 3],
		[448, 4],
		[600, 7],
	])("a text book at %ipx shows %i icons and the title (ac-2)", async (px, count) => {
		await show(text, px);
		expect(icons()).toEqual(TEXT_LIST.slice(0, count));
		expect(isTitleShown()).toBe(true);
	});

	it("a narrower row or larger text only takes icons from the left end (ac-5)", async () => {
		for (const kind of KIND_NAMES) {
			let wider = KINDS[kind].list;
			for (let px = 900; px >= 280; px -= 40) {
				await show(KINDS[kind].props, px);
				expect(wider.slice(0, icons().length), `${kind} at ${px}`).toEqual(icons());
				wider = icons();
			}
			wider = KINDS[kind].list;
			for (let remPx = 14; remPx <= 32; remPx += 2) {
				document.documentElement.style.fontSize = `${remPx}px`;
				await show(KINDS[kind].props, 600);
				expect(wider.slice(0, icons().length), `${kind} at ${remPx}px text`).toEqual(icons());
				wider = icons();
			}
			document.documentElement.style.fontSize = "";
		}
	});

	it("follows a text size that changes while the book is open (ac-5)", async () => {
		const observers = new Set<(entries: []) => void>();
		vi.stubGlobal(
			"ResizeObserver",
			class {
				constructor(readonly measure: (entries: []) => void) {
					observers.add(measure);
				}
				observe() {}
				unobserve() {}
				disconnect() {
					observers.delete(this.measure);
				}
			},
		);
		await show(text, 600);
		expect(icons()).toHaveLength(7);
		const aa = view?.getButton(AA);
		document.documentElement.style.fontSize = "24px";
		await act(async () => {
			for (const measure of observers) measure([]);
		});
		expect(icons()).toEqual(TEXT_LIST.slice(0, 3));
		expect(view?.getButton(AA)).toBe(aa);
		vi.unstubAllGlobals();
	});

	it("Aa is what its panel is anchored to", async () => {
		await show(text, 360);
		const wrapper = document.querySelector<HTMLElement>("[data-testid=panel]")?.parentElement;
		// Radix parks a panel without an anchor above the screen.
		await vi.waitFor(() => expect(wrapper?.style.transform).not.toContain("-200%"));
	});

	it("in fullscreen at 360px and 200% text the way out folds into ⋯, never Aa", async () => {
		document.documentElement.style.fontSize = "32px";
		await show({ ...text, fullscreen: { isOn: true, toggle: noop } }, 360);
		expect(names()).toEqual(["Back", AA, "More actions"]);
		expect((await menuRows()).filter((name) => name === "Leave fullscreen")).toHaveLength(1);
	});

	it("a serial at 360px keeps Aa and RSVP; at 150% text its arrows move into ⋯ (ac-3)", async () => {
		await show(serial, 360);
		expect(names()).toEqual(["Back", "Previous chapter", "Next chapter", RSVP, AA, "More actions"]);
		expect(await menuRows()).not.toContain("Next chapter");
		document.documentElement.style.fontSize = "24px";
		await show(serial, 360);
		expect(names()).toEqual(["Back", RSVP, AA, "More actions"]);
		const rows = await menuRows();
		const folded = [CONTENTS, "Bookmark here", "Listen", SEARCH, AMBIENCE];
		expect(rows.slice(0, 7)).toEqual([...folded, "Previous chapter", "Next chapter"]);
	});

	it.each([
		360, 600,
	])("fullscreen at %ipx has its way out once, in the header (ac-4)", async (px) => {
		await show({ ...text, fullscreen: { isOn: false, toggle: noop } }, px);
		expect(await menuRows()).toContain("Fullscreen");
		const leave = vi.fn();
		await show({ ...text, fullscreen: { isOn: true, toggle: leave } }, px);
		expect(names().filter((name) => name === "Leave fullscreen")).toHaveLength(1);
		expect(icons().slice(0, 2)).toEqual([AA, RSVP]);
		const rows = await menuRows();
		expect(rows).not.toContain("Leave fullscreen");
		expect(rows).not.toContain("Fullscreen");
		await click(view?.getButton("Leave fullscreen") as HTMLElement);
		expect(leave).toHaveBeenCalledTimes(1);
	});

	it("every icon has a name, a tooltip and 44px; toggles and ⋯ carry it as text too (ac-6)", async () => {
		for (const kind of KIND_NAMES) {
			await show(KINDS[kind].props, 0);
			for (const button of view?.container.querySelectorAll<HTMLElement>("header button") ?? []) {
				const name = button.getAttribute("aria-label");
				expect(name).toBeTruthy();
				expect(button.className, `${name}`).toMatch(/\bsize-11\b/);
				if (name !== "Back") expect(button.title, `${name}`).toBeTruthy();
				if (button.hasAttribute("aria-pressed") || button.getAttribute("aria-haspopup") === "menu")
					expect(button.textContent, `Android reads the text of ${name}`).toBe(name);
			}
		}
	});

	it("holds the places of Contents and a PDF's search until they can open", async () => {
		await show({ ...pdf, isReady: false, onContents: null, onSearch: null }, 0);
		expect(icons()).toEqual(KINDS["PDF pages"].list);
		for (const name of [CONTENTS, SEARCH]) expect(view?.getButton(name).disabled).toBe(true);
	});

	it("offers no Listen of the book's voice in RSVP and moves no icon for it", async () => {
		await show({ ...text, words: wordControls({}) }, 600);
		expect(icons()).toEqual([
			AA,
			"Switch to standard reader",
			CONTENTS,
			"Bookmark",
			SEARCH,
			AMBIENCE,
		]);
		const held = view?.getButton("Bookmark").previousElementSibling;
		expect(held?.tagName).toBe("SPAN");
		const list = [AA, "Switch to standard reader", CONTENTS, "Bookmark", SEARCH, AMBIENCE];
		for (const px of WIDTHS) {
			await show({ ...text, words: wordControls({}) }, px);
			const inHeader = icons();
			const rows = (await menuRows()).map((row) => (row === "Bookmark here" ? "Bookmark" : row));
			expect([...inHeader, ...rows.slice(0, list.length - inHeader.length)], `${px}`).toEqual(list);
			expect(rows).not.toContain("Listen");
		}
	});

	it("arms and disarms a comment's spot, and waits for the pages", async () => {
		const toggle = vi.fn();
		const pageComment = { isPlacing: false, toggle, isReady: true };
		await show({ ...comic, pageComment }, 360);
		const button = () => view?.getButton(COMMENT) as HTMLButtonElement;
		expect(button().getAttribute("aria-pressed")).toBe("false");
		await click(button());
		expect(toggle).toHaveBeenCalledTimes(1);
		await show({ ...comic, pageComment: { ...pageComment, isPlacing: true } }, 360);
		expect(button().getAttribute("aria-pressed")).toBe("true");
		await show({ ...comic, pageComment: { ...pageComment, isReady: false } }, 360);
		expect(button().disabled).toBe(true);
	});

	it.each(KIND_NAMES)("the loading header of a %s has the loaded one's icons", async (kind) => {
		const { props } = KINDS[kind];
		for (const px of [...WIDTHS, ...WIDTHS]) {
			if (px === WIDTHS[0] && view) playRain();
			await show(props, px);
			const loaded = names().slice(0, -1);
			const hadTitle = isTitleShown();
			view?.unmount();
			view = await render(
				<LoadingHeader
					book={props.book}
					isPdfPages={kind === "PDF pages"}
					hasComment={!!props.pageComment}
				/>,
			);
			expect(names().slice(0, -1), `${px}`).toEqual(
				loaded.map((name) => (name.startsWith(AMBIENCE) ? AMBIENCE : name)),
			);
			expect(isTitleShown(), `title at ${px}`).toBe(hadTitle);
		}
	});
});

describe("ambient sound that is on (LESE-440.4)", () => {
	const ON = "Ambient sound, on: Rain · Café";
	const running = () => view?.container.querySelectorAll('[data-reader-action="ambience"]') ?? [];

	it.each(
		KIND_NAMES,
	)("%s: its icon is in the header at any width and text size, never in ⋯", async (kind) => {
		playRain();
		for (const remPx of [16, 24, 32]) {
			document.documentElement.style.fontSize = `${remPx}px`;
			for (const px of WIDTHS) {
				await show(KINDS[kind].props, px);
				expect(running(), `${px}/${remPx}`).toHaveLength(1);
				expect(icons().at(-1)).toBe(ON);
				expect(icons()[0]).toBe(AA);
				const rows = await menuRows();
				expect(rows.filter((name) => name.startsWith(AMBIENCE))).toEqual([]);
				const others = KINDS[kind].list.filter((name) => name !== AMBIENCE);
				const inHeader = icons().slice(0, -1);
				const folded = others.slice(inHeader.length);
				expect(inHeader).toEqual(others.slice(0, inHeader.length));
				expect(rows.slice(0, folded.length)).toEqual(
					folded.map((name) => (name === "Bookmark" ? "Bookmark here" : name)),
				);
			}
		}
	});

	it("is tinted and names the mix; silent it stays, plain, and says why", async () => {
		playRain();
		await show(text, 360);
		const button = view?.getButton(ON) as HTMLButtonElement;
		expect(button.title).toBe(ON);
		expect(button.className).toContain("text-primary");
		row.isVoiceOn = true;
		await show(text, 360);
		const silent = view?.getButton(
			"Ambient sound: Rain · Café. Silent until you close Listen",
		) as HTMLButtonElement;
		expect(silent.title).toBe("Ambient sound: Rain · Café. Silent until you close Listen");
		expect(silent.className).not.toContain("text-primary");
	});

	it("a press opens the mixer, on a phone too", async () => {
		playRain();
		openMixer.mockClear();
		await show(text, 360);
		await act(async () => view?.getButton(ON)?.click());
		expect(openMixer).toHaveBeenCalledOnce();
	});

	it("stopped, it folds into ⋯ again", async () => {
		await show(text, 360);
		expect(running()).toHaveLength(0);
		expect(await menuRows()).toContain(AMBIENCE);
	});
});

describe("⋯ in four groups (LESE-440.5)", () => {
	const fullscreen = { isOn: false, toggle: noop };
	const sourced = { catalogId: null, sourceUrl: "https://example.org/book" };

	it("folded actions, reading, the book, managing it", async () => {
		const words = wordControls();
		words.playback.autoScroll.canStart = true;
		const book = { ...serial.book, ...sourced } as Book;
		document.documentElement.style.fontSize = "24px";
		await show({ ...serial, book, words, fullscreen }, 360);
		expect(await menuGroups()).toEqual([
			[CONTENTS, "Bookmark here", "Listen", SEARCH, AMBIENCE, "Previous chapter", "Next chapter"],
			["Auto-scroll", "Fullscreen", "Quick RSVP"],
			["Open on website", "Book details"],
			["Manage book…"],
		]);
	});

	it("a group without items leaves no rule", async () => {
		await show(comic, 900);
		expect(await menuGroups()).toEqual([["Book details"], ["Manage book…"]]);
		await show({ ...comic, fullscreen }, 900);
		expect(await menuGroups()).toEqual([["Fullscreen"], ["Book details"], ["Manage book…"]]);
	});

	it("has no Listen settings row", async () => {
		for (const px of WIDTHS) {
			await show(text, px);
			expect(await menuRows()).not.toContain("Listen settings");
		}
	});
});
