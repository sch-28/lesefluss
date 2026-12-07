import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Book } from "@/services/db/schema";
import { type Rendered, render } from "@/test/render";
import { SPINNER_DELAY_MS } from "../../pages/use-late";

vi.mock("../use-book-pages", () => ({ useBookPages: () => ({ status: "opening" }) }));
vi.mock("../use-shown-pages", () => ({
	useShownPages: () => ({ renderer: null, rotation: 0, onLink: vi.fn(), confirm: null }),
}));
vi.mock("../use-webtoon-offer", () => ({ useWebtoonOffer: () => {} }));
vi.mock("../file-view", () => ({ FileView: () => null }));

const { FilePages } = await import("../file-pages");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.useRealTimers();
});

describe("FilePages while a streamed comic opens (LESE-367)", () => {
	it("shows a spinner once the wait is long enough to notice", async () => {
		vi.useFakeTimers();
		const props = {
			book: { id: "b" } as Book,
			file: {},
			view: { jumpTo: vi.fn() },
			page: 0,
			zoom: {},
			direction: "ltr",
			spreads: null,
			onPlan: vi.fn(),
			onPages: vi.fn(),
		} as unknown as Parameters<typeof FilePages>[0];
		view = await render(<FilePages {...props} />);
		expect(view.container.querySelector('[aria-label="Opening pages"]')).toBeNull();
		await act(async () => {
			vi.advanceTimersByTime(SPINNER_DELAY_MS);
		});
		expect(view.container.querySelector('[aria-label="Opening pages"]')).not.toBeNull();
	});
});
