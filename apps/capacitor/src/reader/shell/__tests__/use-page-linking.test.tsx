import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Book } from "@/services/db/schema";
import { type Rendered, render } from "@/test/render";

let current: unknown = null;
let finishLeads: (leads: string[] | null) => void = () => {};
const buildPageMapFor = vi.fn(async () => null);
let onPage: (done: number, total: number) => void = () => {};
let leadsSignal: AbortSignal | null = null;

vi.mock("@/services/page-maps", () => ({
	currentPageMap: async () => current,
	buildPageMapFor: (...args: unknown[]) => buildPageMapFor(...(args as [])),
}));
vi.mock("../../pages/pdf-page-leads", () => ({
	readPdfPageLeads: (_path: string, progress: typeof onPage, signal: AbortSignal) => {
		onPage = progress;
		leadsSignal = signal;
		return new Promise((resolve) => {
			finishLeads = resolve;
		});
	},
}));

const { usePageLinking } = await import("../use-page-linking");
const { PageLinkingStatus } = await import("../page-linking-status");

const book = {
	id: "b1",
	filePath: "originals/b1.pdf",
	originalSha256: "abc",
	contentRev: 1,
	tokenizerVersion: 2,
	wordCount: 500,
} as Book & { filePath: string };

function Probe({ of }: { of: Book & { filePath: string } }) {
	return <PageLinkingStatus linking={usePageLinking(of).linking} />;
}

const settle = () =>
	act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});

let view: Rendered | null = null;
beforeEach(() => {
	current = null;
	buildPageMapFor.mockClear();
});
afterEach(() => {
	view?.unmount();
	view = null;
});

describe("linking an older PDF's pages on its first page view", () => {
	it("C8: says how far it is, links the pages from their text, then says nothing", async () => {
		view = await render(<Probe of={book} />);
		await settle();
		expect(view.text()).toBe("Preparing pages");
		act(() => onPage(120, 480));
		expect(view.text()).toBe("Preparing pages 120 / 480");
		act(() => onPage(121, 480));
		expect(view.text()).toBe("Preparing pages 120 / 480");
		act(() => onPage(144, 480));
		expect(view.text()).toBe("Preparing pages 144 / 480");
		expect(view.container.querySelector("[role=status]")).not.toBeNull();
		await act(async () => finishLeads(["a", "b"]));
		await settle();
		expect(buildPageMapFor).toHaveBeenCalledWith("b1", ["a", "b"]);
		expect(view.text()).toBe("");
	});

	it("does nothing when the book's map is current", async () => {
		current = { starts: [0], status: ["lead"] };
		view = await render(<Probe of={book} />);
		await settle();
		expect(view.text()).toBe("");
		expect(buildPageMapFor).not.toHaveBeenCalled();
	});

	it("does nothing for a PDF without text", async () => {
		view = await render(<Probe of={{ ...book, wordCount: 0 }} />);
		await settle();
		expect(view.text()).toBe("");
	});

	it("stops without building when the view closes first", async () => {
		view = await render(<Probe of={book} />);
		await settle();
		expect(leadsSignal?.aborted).toBe(false);
		view.unmount();
		view = null;
		expect(leadsSignal?.aborted).toBe(true);
		await act(async () => finishLeads(null));
		expect(buildPageMapFor).not.toHaveBeenCalled();
	});
});
