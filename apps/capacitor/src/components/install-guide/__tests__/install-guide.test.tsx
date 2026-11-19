import { afterEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../../test/render";

const books = vi.hoisted(() => ({ data: { books: [] as unknown[] }, isPending: false }));
vi.mock("@/services/db/hooks", () => ({ queryHooks: { useBooks: () => books } }));
const copyToClipboard = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/utils/clipboard", () => ({ copyToClipboard }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/components/toast", () => ({ toast }));
const kind = vi.hoisted(() => vi.fn<() => "safari" | "other" | null>(() => "safari"));
vi.mock("@/utils/platform", () => ({ installGuideKind: kind }));

const { InstallGuide, installGuideActions } = await import("../install-guide");
const { shouldOfferInstallGuide } = await import("../dismissal");

function Harness({ guide, onDone }: { guide: "safari" | "other"; onDone: () => void }) {
	const { primary, secondary } = installGuideActions(guide, onDone);
	return (
		<>
			<InstallGuide kind={guide} />
			<button type="button" onClick={primary.onClick}>
				{primary.label}
			</button>
			<button type="button" onClick={secondary.onClick}>
				{secondary.label}
			</button>
		</>
	);
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	localStorage.clear();
	books.data = { books: [] };
	books.isPending = false;
	kind.mockReturnValue("safari");
	vi.clearAllMocks();
});

describe("Add to Home Screen guide", () => {
	it("invites to the Home Screen with Share, then Add to Home Screen, before any import", async () => {
		view = await render(<Harness guide="safari" onDone={vi.fn()} />);
		const text = view.text();
		expect(text).toContain("Add Lesefluss to your Home Screen");
		expect(text).toContain(
			"It opens full screen like an app, works offline and keeps your library safe.",
		);
		expect(text).toContain(
			"Safari can clear them after a week without use. Sign in to sync them to the app.",
		);
		const steps = [...view.container.querySelectorAll("ol > li")].map((li) => li.textContent);
		expect(steps[0]).toContain("Tap Share");
		expect(steps[1]).toContain("Add to Home Screen");
		expect(steps[2]).toContain("Open Lesefluss from the Home Screen");
		expect(view.container.querySelector("[data-testid=install-guide-data-note]")).toBeNull();
	});

	it("says books in the tab stay there and recommends signing in, once the tab holds books", async () => {
		books.data = { books: [{ id: "b1" }] };
		view = await render(<Harness guide="safari" onDone={vi.fn()} />);
		const note = view.container.querySelector("[data-testid=install-guide-data-note]");
		expect(note?.textContent).toContain("do not move to the Home Screen app");
		expect(note?.textContent).toContain("Sign in to sync them over");
	});

	it("shows nothing until the books load, so the picture never swaps for the note", async () => {
		books.isPending = true;
		view = await render(<Harness guide="safari" onDone={vi.fn()} />);
		expect(view.container.querySelector("[data-testid=install-guide]")).toBeNull();
		books.isPending = false;
		books.data = { books: [{ id: "b1" }] };
		await view.rerender(<Harness guide="safari" onDone={vi.fn()} />);
		expect(view.container.querySelector("[data-testid=install-guide-data-note]")).not.toBeNull();
	});

	it.each([
		"I added it",
		"Continue in Safari anyway",
	])("remembers the dismissal from %s", async (label) => {
		const onDone = vi.fn();
		view = await render(<Harness guide="safari" onDone={onDone} />);
		expect(shouldOfferInstallGuide()).toBe(true);
		await click(view.getButton(label));
		expect(onDone).toHaveBeenCalledOnce();
		expect(shouldOfferInstallGuide()).toBe(false);
	});

	it("sends another iOS browser to Safari; copying the link keeps the guide", async () => {
		kind.mockReturnValue("other");
		const onDone = vi.fn();
		view = await render(<Harness guide="other" onDone={onDone} />);
		expect(view.text()).toContain("Open this page in Safari");
		expect(view.text()).toContain(
			"Books added here stay in this browser. Sign in to sync them to the app.",
		);
		await click(view.getButton("Copy link"));
		expect(copyToClipboard).toHaveBeenCalledOnce();
		expect(toast.success).toHaveBeenCalled();
		expect(onDone).not.toHaveBeenCalled();
		expect(shouldOfferInstallGuide()).toBe(true);
		await click(view.getButton("Continue here"));
		expect(onDone).toHaveBeenCalledOnce();
		expect(shouldOfferInstallGuide()).toBe(false);
	});

	it("is never offered where there is no guide (Android, desktop, Home Screen app, native app)", () => {
		kind.mockReturnValue(null);
		expect(shouldOfferInstallGuide()).toBe(false);
	});
});
