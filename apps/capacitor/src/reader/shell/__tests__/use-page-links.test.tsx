import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flush, type Rendered, render } from "@/test/render";
import type { PageLinkTarget } from "../../pages/page-content";

const openLink = vi.hoisted(() => vi.fn());
vi.mock("@/utils/open-link", () => ({ openLink }));

const { usePageLinks } = await import("../use-page-links");

let follow: ((target: PageLinkTarget) => void) | undefined;
function Harness({ jumpTo }: { jumpTo: ((page: number) => void) | null }) {
	const links = usePageLinks(jumpTo);
	follow = links.onLink;
	return links.confirm;
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	follow = undefined;
	openLink.mockClear();
	document.body.innerHTML = "";
	document.body.style.pointerEvents = "";
});

const buttonIn = (name: string) =>
	[...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);

describe("a tap on a link in a page", () => {
	it("jumps to a page of the book, opening nothing", async () => {
		const jumpTo = vi.fn();
		view = await render(<Harness jumpTo={jumpTo} />);
		await act(async () => follow?.({ kind: "page", page: 41 }));
		expect(jumpTo).toHaveBeenCalledWith(41);
		expect(openLink).not.toHaveBeenCalled();
		expect(document.body.querySelector("[role=alertdialog]")).toBeNull();
	});

	it("shows a web address whole and opens it only after Open link", async () => {
		const jumpTo = vi.fn();
		view = await render(<Harness jumpTo={jumpTo} />);
		const url = "https://example.org/a/very/long/path?with=query#and-hash";
		await act(async () => follow?.({ kind: "web", url }));
		await flush();
		expect(document.body.querySelector("[data-testid=page-link-url]")?.textContent).toBe(url);
		expect(document.body.querySelector("[data-testid=page-link-host]")?.textContent).toBe(
			"example.org",
		);
		for (const id of ["page-link-host", "page-link-url"])
			expect(document.body.querySelector(`[data-testid=${id}]`)?.className).toContain("break-all");
		expect(openLink).not.toHaveBeenCalled();
		await act(async () => buttonIn("Open link")?.click());
		expect(openLink).toHaveBeenCalledExactlyOnceWith(url);
		expect(jumpTo).not.toHaveBeenCalled();
	});

	it("opens nothing on Cancel", async () => {
		view = await render(<Harness jumpTo={vi.fn()} />);
		await act(async () => follow?.({ kind: "web", url: "https://example.org/" }));
		await flush();
		await act(async () => buttonIn("Cancel")?.click());
		await flush();
		expect(openLink).not.toHaveBeenCalled();
		expect(document.body.querySelector("[data-testid=page-link-url]")).toBeNull();
	});

	it("offers no links before the view can jump", async () => {
		view = await render(<Harness jumpTo={null} />);
		expect(follow).toBeUndefined();
	});
});
