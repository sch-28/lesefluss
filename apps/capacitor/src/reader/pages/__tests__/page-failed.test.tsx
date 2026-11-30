import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "@/test/render";
import { type PageFailReason, pageFailReasonOf, pageFailRetries } from "../page-fail";
import { PageFrame } from "../page-frame";
import type { PageState } from "../render-scheduler";

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const frame = (state: PageState, onRetry = vi.fn()) =>
	render(
		<PageFrame
			size={{ width: 300, height: 400 }}
			state={state}
			label="Page 3 of 9"
			isEink={false}
			onRetry={onRetry}
			onReadAsText={null}
		/>,
	);

const failed = (reason: PageFailReason): PageState => ({ status: "failed", reason });

describe("a page that did not draw", () => {
	it("names why from the file's own error, telling a retry that can help from one that cannot", () => {
		const reasons = [
			"FILE_READ_FAILED",
			"EPUB_FIXED_LAYOUT",
			"IMPORT_TOO_LARGE",
			"COMIC_PAGE_NOT_IMAGE",
			"COMIC_UNSUPPORTED",
			"COMIC_DAMAGED",
			"COMIC_PAGE_TOO_LARGE",
			"COMIC_ENCRYPTED",
			"COMIC_PAGE_NO_CANVAS",
			"SOURCE_UNREACHABLE",
			"SOURCE_BAD_ANSWER",
			"SOURCE_NO_RANGES",
			"anything else",
			"toString",
		].map((code) => pageFailReasonOf(new Error(code)));
		expect(reasons).toEqual([
			"device",
			"no-size",
			"too-large",
			"not-image",
			"not-image",
			"damaged",
			"too-large",
			"encrypted",
			"no-canvas",
			"connection",
			"connection",
			"keep-offline",
			"page",
			"page",
		]);
		expect(pageFailReasonOf("not an error")).toBe("page");
	});

	it("offers Try again where drawing again may work", async () => {
		const onRetry = vi.fn();
		view = await frame(failed("page"), onRetry);
		expect(view.text()).toContain("This page can't be shown.");
		view.getButton("Try again").click();
		expect(onRetry).toHaveBeenCalledOnce();
	});

	it("retries a dropped storage but sends a storage without parts to Keep offline", () => {
		expect(pageFailRetries("connection")).toBe(true);
		expect(pageFailRetries("keep-offline")).toBe(false);
	});

	it.each([
		["no-size", "the file doesn't say how large it is"],
		["too-large", "it's too large"],
		["not-image", "it's not a picture this app can read"],
		["damaged", "it's damaged in the file"],
		["encrypted", "the file is protected with a password"],
		["no-canvas", "this device can't draw pages"],
	] as const)("says why a %s page never draws, and offers no Try again", async (reason, why) => {
		view = await frame(failed(reason));
		expect(view.text()).toContain(why);
		expect(view.queryButton("Try again")).toBeNull();
	});

	it("keeps the page's name but lets its buttons reach a screen reader", async () => {
		view = await frame(failed("device"));
		const page = view.container.querySelector("[data-testid=page-view-page]");
		expect(page?.getAttribute("role")).toBe("group");
		expect(page?.getAttribute("aria-label")).toBe("Page 3 of 9");
		expect(view.getButton("Try again")).toBeTruthy();
	});
});

describe("a shown page", () => {
	it("is an image named by its page, its drawing hidden behind that name", async () => {
		const element = document.createElement("canvas");
		view = await frame({
			status: "drawn",
			page: { element, scale: 1, release: () => {} },
		} as PageState);
		const page = view.container.querySelector("[data-testid=page-view-page]");
		expect(page?.getAttribute("role")).toBe("img");
		expect(page?.getAttribute("aria-label")).toBe("Page 3 of 9");
		expect(element.getAttribute("aria-hidden")).toBe("true");
	});
});
