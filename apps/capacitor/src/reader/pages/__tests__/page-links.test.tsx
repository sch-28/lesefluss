import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flush, type Rendered, render } from "@/test/render";
import { PageLinks } from "../page-links";
import type { PageRenderer } from "../page-renderer";
import { tapLinkAt } from "../tap-link";

const renderer = {
	pageCount: 5,
	size: () => ({ width: 100, height: 100 }),
	measure: async () => ({ width: 100, height: 100 }),
	draw: () => new Promise(() => {}),
	close: async () => {},
	links: async (index: number) =>
		index === 0
			? [
					{
						rect: { x: 0, y: 0, width: 0.5, height: 0.1 },
						target: { kind: "page" as const, page: 3 },
					},
					{
						rect: { x: 0, y: 0.5, width: 1, height: 0.1 },
						target: { kind: "web" as const, url: "https://example.org/" },
					},
				]
			: [],
} satisfies PageRenderer;

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

async function mount(onLink = vi.fn()) {
	view = await render(
		<div data-testid="page">
			<PageLinks renderer={renderer} index={0} onLink={onLink} />
		</div>,
	);
	await flush();
	const links = [...view.container.querySelectorAll<HTMLButtonElement>("[data-page-link]")];
	return { onLink, links, host: view.container };
}

const boxAt = (el: HTMLElement, left: number, top: number, size = 20) =>
	vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
		left,
		top,
		right: left + size,
		bottom: top + size,
	} as DOMRect);

describe("links in a page", () => {
	it("are named buttons placed over the page, taking no pointer", async () => {
		const { links } = await mount();
		expect(links.map((l) => l.getAttribute("aria-label"))).toEqual([
			"Link to page 4",
			"Link to https://example.org/",
		]);
		expect(links[1]?.title).toBe("https://example.org/");
		expect(links[1]?.style.top).toBe("50%");
		expect(links[0]?.className).toContain("pointer-events-none");
	});

	it("follow from the keyboard as any button", async () => {
		const { links, onLink } = await mount();
		await act(async () => links[0]?.click());
		expect(onLink).toHaveBeenCalledWith({ kind: "page", page: 3 });
	});

	it("follow a tap that lands on one, and let any other tap through", async () => {
		const { links, onLink, host } = await mount();
		const [toPage, toWeb] = links as unknown as [HTMLElement, HTMLElement];
		boxAt(toPage, 0, 0);
		boxAt(toWeb, 0, 100);
		expect(tapLinkAt(host, { x: 50, y: 50 })).toBe(false);
		expect(onLink).not.toHaveBeenCalled();
		expect(tapLinkAt(host, { x: 10, y: 110 })).toBe(true);
		expect(onLink).toHaveBeenCalledWith({ kind: "web", url: "https://example.org/" });
		expect(tapLinkAt(null, { x: 10, y: 10 })).toBe(false);
	});

	it("take a near miss on a small link, the nearest one winning", async () => {
		const { links, onLink, host } = await mount();
		const [toPage, toWeb] = links as unknown as [HTMLElement, HTMLElement];
		boxAt(toPage, 100, 100, 10);
		boxAt(toWeb, 100, 140, 10);
		expect(tapLinkAt(host, { x: 105, y: 127 })).toBe(true);
		expect(onLink).toHaveBeenLastCalledWith({ kind: "web", url: "https://example.org/" });
		expect(tapLinkAt(host, { x: 140, y: 105 })).toBe(false);
	});

	it("drop the browser's own click for the same touch, so it cannot press what opened", async () => {
		const { links, host } = await mount();
		vi.useFakeTimers();
		try {
			boxAt(links[0] as HTMLElement, 0, 0);
			const pressed = vi.fn();
			const underFinger = document.createElement("button");
			underFinger.addEventListener("click", pressed);
			document.body.append(underFinger);
			expect(tapLinkAt(host, { x: 10, y: 10 })).toBe(true);
			underFinger.click();
			expect(pressed).not.toHaveBeenCalled();
			underFinger.click();
			expect(pressed).toHaveBeenCalledTimes(1);
			expect(tapLinkAt(host, { x: 10, y: 10 })).toBe(true);
			vi.advanceTimersByTime(700);
			underFinger.click();
			expect(pressed).toHaveBeenCalledTimes(2);
			underFinger.remove();
		} finally {
			vi.useRealTimers();
		}
	});
});
