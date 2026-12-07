import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: vi.fn(async ({ key }: { key: string }) => ({
			value: key === "sync_withheld_book_count" ? "2" : null,
		})),
		set: vi.fn(async () => {}),
		remove: vi.fn(async () => {}),
	},
}));

const { useWithheldNotice } = await import("../app-update-notice");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const seen: { isLoading: boolean; count: number }[] = [];
function Probe() {
	const { isLoading, withheldBookCount } = useWithheldNotice();
	seen.push({ isLoading, count: withheldBookCount });
	return null;
}

describe("useWithheldNotice", () => {
	it("holds the library back until the stored count is read, so the bar never arrives late", async () => {
		view = await render(<Probe />);
		expect(seen[0]).toEqual({ isLoading: true, count: 0 });
		await vi.waitFor(async () => {
			await act(async () => {});
			expect(seen.at(-1)?.isLoading).toBe(false);
		});
		for (const s of seen.filter((s) => !s.isLoading)) expect(s.count).toBe(2);
	});
});
