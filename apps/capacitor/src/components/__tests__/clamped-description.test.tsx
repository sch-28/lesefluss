import { afterEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../test/render";

const openLink = vi.fn();
vi.mock("@/utils/open-link", () => ({ openLink: (url: string) => openLink(url) }));
vi.mock("../app-shell/page-header", () => ({
	PageHeader: () => <header />,
}));

const { ClampedDescription } = await import("../clamped-description");
const { DetailShell } = await import("../../pages/_shared/detail-shell");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	openLink.mockClear();
	vi.restoreAllMocks();
});

const URL_TEXT =
	"Based on https://comicbookreadingorders.com/guides/jonathan-hickman-marvel-reading-order/. Enjoy.";

describe("ClampedDescription (LESE-426)", () => {
	it("makes an address a link that opens outside the app, without the sentence's full stop", async () => {
		view = await render(<ClampedDescription text={URL_TEXT} />);
		const link = view.container.querySelector("a");
		expect(link?.getAttribute("href")).toBe(
			"https://comicbookreadingorders.com/guides/jonathan-hickman-marvel-reading-order/",
		);
		expect(view.text()).toContain("/. Enjoy.");
		await click(link as HTMLElement);
		expect(openLink).toHaveBeenCalledWith(
			"https://comicbookreadingorders.com/guides/jonathan-hickman-marvel-reading-order/",
		);
	});

	it("lets a long address wrap after its separators instead of mid-word (LESE-421.2)", async () => {
		view = await render(<ClampedDescription text={URL_TEXT} />);
		const link = view.container.querySelector("a") as HTMLAnchorElement;
		expect(link.textContent).toBe(
			"https://comicbookreadingorders.com/guides/jonathan-hickman-marvel-reading-order/",
		);
		const breaksAfter = [...link.querySelectorAll("wbr")].map((wbr) =>
			wbr.previousSibling?.textContent?.at(-1),
		);
		expect(breaksAfter).toEqual(["/", ".", "/", "/"]);
		expect(link.innerHTML).not.toContain("https:/<wbr>");
	});

	it("keeps a bracket the address opened itself, and finds every address in the text", async () => {
		view = await render(
			<ClampedDescription text="https://a.org/x first (see https://en.wikipedia.org/wiki/Foo_(bar)), then http://b.org/y?q=1。" />,
		);
		const hrefs = [...view.container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
		expect(hrefs).toEqual([
			"https://a.org/x",
			"https://en.wikipedia.org/wiki/Foo_(bar)",
			"http://b.org/y?q=1",
		]);
		expect(view.text()).toContain("(bar)), then");
	});

	it("links only http and https addresses", async () => {
		view = await render(
			<ClampedDescription text="See ftp://x.org/a or javascript:alert(1) or www.x.org" />,
		);
		expect(view.container.querySelector("a")).toBeNull();
	});

	it("wraps a long address anywhere rather than run past the page", async () => {
		view = await render(<ClampedDescription text={URL_TEXT} />);
		const box = view.container.querySelector("[data-testid=detail-description] > div");
		expect(box?.className).toContain("[overflow-wrap:anywhere]");
	});

	it("folds to three lines, and More unfolds the rest in place", async () => {
		vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(400);
		vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(66);
		view = await render(<ClampedDescription text={"One.\n\nTwo.\n\nThree."} />);
		const box = () =>
			view?.container.querySelector("[data-testid=detail-description] > div") as HTMLElement;
		expect(box().className).toContain("line-clamp-3");
		await click(view.getButton("More"));
		expect(box().className).not.toContain("line-clamp-3");
		await click(view.getButton("Less"));
		expect(box().className).toContain("line-clamp-3");
		expect(view.getButton("More")).toBeTruthy();
	});

	it("offers no More when the text fits", async () => {
		view = await render(<ClampedDescription text="Short." />);
		expect(view.container.querySelector("button")).toBeNull();
	});
});

describe("DetailShell descriptionBelow (LESE-426)", () => {
	it("puts the text under the header at full width, with the primary action still beside the cover", async () => {
		view = await render(
			<DetailShell
				cover={null}
				title="Dark Reign"
				primaryAction={{ label: "Start #1", onClick: vi.fn() }}
				descriptionBelow="A long description."
			/>,
		);
		const hero = view.container.querySelector("section");
		const description = view.container.querySelector("[data-testid=detail-description]");
		expect(hero?.contains(view.getButton("Start #1"))).toBe(true);
		expect(hero?.contains(description)).toBe(false);
		expect(description?.textContent).toContain("A long description.");
	});
});
