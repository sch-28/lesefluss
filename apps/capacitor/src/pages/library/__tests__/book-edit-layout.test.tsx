import type React from "react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../../test/render";

vi.mock("@tanstack/react-router", () => ({
	useRouter: () => ({ history: { canGoBack: () => true, back: vi.fn() } }),
}));
const media = vi.hoisted(() => ({ isWide: true }));
vi.mock("../../../hooks/use-media-query", () => ({ useMediaQuery: () => media.isWide }));
const mac = vi.hoisted(() => ({ isMac: false }));
vi.mock("../../../commands/keys", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../../commands/keys")>();
	return {
		...actual,
		formatKey: (spec: string) => actual.formatKey(spec, mac.isMac),
		matchesKey: (e: KeyboardEvent, spec: string) => actual.matchesKey(e, spec, mac.isMac),
	};
});

const { BookEditLayout } = await import("../book-edit-layout");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	media.isWide = true;
	vi.restoreAllMocks();
});

const onCancel = vi.fn();
const show = (form: React.ReactNode = <p>form</p>) =>
	render(
		<BookEditLayout
			title="Edit"
			status=""
			cancelLabel="Cancel"
			saveLabel="Save"
			onCancel={onCancel}
			onSave={vi.fn()}
			canSave
			isSaving={false}
			isBusy={false}
		>
			{form}
		</BookEditLayout>,
	);

describe("BookEditLayout keyboard hint", () => {
	it("names Ctrl off a Mac", async () => {
		mac.isMac = false;
		view = await show();
		expect(view.text()).toContain("Ctrl+S save · Esc cancel");
		expect(view.text()).not.toContain("⌘");
	});

	it("names ⌘ on a Mac", async () => {
		mac.isMac = true;
		view = await show();
		expect(view.text()).toContain("⌘+S save · Esc cancel");
	});
});

describe("BookEditLayout header", () => {
	it("has one Back and one Cancel, both leaving through the page's cancel", async () => {
		onCancel.mockClear();
		view = await show();
		const names = [...view.container.querySelectorAll("button")].map(
			(b) => b.getAttribute("aria-label") ?? b.textContent,
		);
		expect(names.filter((n) => n === "Cancel")).toHaveLength(1);
		expect(names.filter((n) => n === "Back")).toHaveLength(1);
		await click(view.getButton("Back"));
		expect(onCancel).toHaveBeenCalledTimes(1);
	});
});

describe("BookEditLayout on a phone", () => {
	it("pads its content once: the shell already holds the bar's room (LESE-429)", async () => {
		media.isWide = false;
		view = await show();
		const main = view.container.querySelector("main") as HTMLElement;
		expect(main.className).toContain("pb-10");
		expect(main.className).not.toContain("pb-24");
	});
});

describe("BookEditLayout on a phone, with the keyboard up", () => {
	const top = (y: number, height = 40) =>
		({ top: y, bottom: y + height, left: 0, right: 300, width: 300, height }) as DOMRect;

	async function focusDescriptionAt(fieldTop: number) {
		media.isWide = false;
		view = await show(<textarea aria-label="Description" />);
		const field = view.container.querySelector("textarea") as HTMLTextAreaElement;
		const bar = view.container.querySelector("[data-toast-clear]") as HTMLElement;
		const scrolled = vi.fn();
		field.scrollIntoView = scrolled;
		vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
			this: Element,
		) {
			if (this === bar) return top(500, 64);
			return this === field ? top(fieldTop, 96) : top(0);
		});
		await act(async () => {
			field.focus();
			window.dispatchEvent(new Event("resize"));
			await new Promise((r) => requestAnimationFrame(() => r(null)));
		});
		return scrolled;
	}

	it("scrolls a field the bottom bar covers to the middle of what is left", async () => {
		expect(await focusDescriptionAt(450)).toHaveBeenCalledWith({ block: "center" });
	});

	it("leaves a field above the bar where it is", async () => {
		expect(await focusDescriptionAt(200)).not.toHaveBeenCalled();
	});
});
