import { afterEach, describe, expect, it, vi } from "vitest";
import type { Book } from "@/services/db/schema";
import { type Rendered, render } from "../../../test/render";

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ navigate: () => {} }) }));
vi.mock("@/services/desktop", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/services/desktop")>()),
	customFrame: () => ({ frame: "custom", controls: "right" }),
}));
vi.mock("@/contexts/theme-context", () => ({ useTheme: () => ({ isEinkMode: false }) }));
const PHONE = 360;
let headerWidth = PHONE;
vi.mock("@/hooks/use-element-width", () => ({ useElementWidth: () => headerWidth }));
vi.mock("@/services/tts", () => ({ IS_READ_ALOUD_SUPPORTED: true }));
vi.mock("@/components/app-shell/window-controls", () => ({ WindowControls: () => null }));
vi.mock("@/pages/reader/reader-skeleton", () => ({
	ReaderSkeleton: () => <div data-testid="reader-skeleton" />,
}));

const { useHasWindowBarHeader } = await import("@/components/app-shell/window-bar");
const { ReaderOpening } = await import("../reader-opening");

let view: Rendered | undefined;
afterEach(() => {
	headerWidth = PHONE;
	view?.unmount();
	view = undefined;
});

const textBook = {
	id: "b",
	title: "001. Fantastic Four",
	sourceConnectorId: "c1",
	positionUnit: "word",
} as unknown as Book;
const pageBook = { ...textBook, positionUnit: "page" } as Book;

let windowBar = false;
function WindowBarProbe() {
	windowBar = useHasWindowBarHeader();
	return null;
}

const buttons = () =>
	[...(view?.container.querySelectorAll("header button") ?? [])].map((b) => ({
		name: b.getAttribute("aria-label"),
		disabled: (b as HTMLButtonElement).disabled,
	}));

describe("the reader's first paint (LESE-370)", () => {
	it("is the window bar with back, the clean title and the reader's icons held disabled", async () => {
		view = await render(
			<>
				<WindowBarProbe />
				<ReaderOpening book={textBook} />
			</>,
		);
		expect(windowBar).toBe(true);
		expect(view.container.querySelector("h1")?.textContent).toBe("Fantastic Four");
		expect(buttons()).toEqual([
			{ name: "Back", disabled: false },
			{ name: "Contents and annotations", disabled: true },
			{ name: "Switch to RSVP reader", disabled: true },
			{ name: "Appearance", disabled: true },
			{ name: "More", disabled: true },
		]);
		expect(view.container.querySelector('[data-testid="reader-skeleton"]')).not.toBeNull();
	});

	it("holds the word actions the loaded header shows at a wide row", async () => {
		headerWidth = 1200;
		view = await render(<ReaderOpening book={textBook} />);
		expect(buttons().map((b) => b.name)).toEqual([
			"Back",
			"Ambient sound",
			"Search in book",
			"Listen",
			"Bookmark",
			"Contents and annotations",
			"Switch to RSVP reader",
			"Appearance",
			"More",
		]);
	});

	it("holds a page book's Draw and Contents slots and leaves the loader to its pages", async () => {
		view = await render(<ReaderOpening book={pageBook} />);
		expect(buttons().map((b) => b.name)).toEqual([
			"Back",
			"Contents and annotations",
			"Draw on pages",
			"Appearance",
			"More",
		]);
		expect(view.container.querySelector('[data-testid="reader-skeleton"]')).toBeNull();
	});

	it("holds a page book's ambient sound at a wide row", async () => {
		headerWidth = 1200;
		view = await render(<ReaderOpening book={pageBook} />);
		expect(buttons().map((b) => b.name)).toEqual([
			"Back",
			"Ambient sound",
			"Bookmark",
			"Contents and annotations",
			"Draw on pages",
			"Appearance",
			"More",
		]);
	});

	it("holds a PDF opening as pages like a page book, its row known or not (LESE-440.1)", async () => {
		for (const book of [textBook, undefined]) {
			view = await render(<ReaderOpening book={book} isPdfPages />);
			expect(buttons().map((b) => b.name)).toEqual([
				"Back",
				"Contents and annotations",
				"Draw on pages",
				"Appearance",
				"More",
			]);
			expect(view.container.querySelector('[data-testid="reader-skeleton"]')).toBeNull();
			view.unmount();
			view = undefined;
		}
	});

	it("holds a serial's chapter arrows and folds for them, as the loaded header does (LESE-440.1)", async () => {
		const serial = { ...textBook, seriesId: "s" } as Book;
		// Room for five icons beside a title, three of them once the arrows are in.
		headerWidth = 480;
		view = await render(<ReaderOpening book={serial} />);
		expect(buttons().map((b) => b.name)).toEqual([
			"Back",
			"Previous chapter",
			"Next chapter",
			"Contents and annotations",
			"Switch to RSVP reader",
			"Appearance",
			"More",
		]);
		expect(buttons().every((b) => b.disabled || b.name === "Back")).toBe(true);
		view.unmount();
		view = await render(<ReaderOpening book={textBook} />);
		expect(buttons().map((b) => b.name)).toContain("Bookmark");
	});

	it("has the full row before the book row is known", async () => {
		view = await render(<ReaderOpening book={undefined} />);
		expect(buttons().map((b) => b.name)).toEqual([
			"Back",
			"Contents and annotations",
			"Switch to RSVP reader",
			"Appearance",
			"More",
		]);
	});
});
