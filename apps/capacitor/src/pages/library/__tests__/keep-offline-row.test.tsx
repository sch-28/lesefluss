import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "@/test/book-fixture";
import { click, flush, type Rendered, render } from "@/test/render";

const state = vi.hoisted(() => ({
	reach: "here" as "none" | "checking" | "here" | "not-here",
	uploading: false,
}));
const keep = vi.hoisted(() => ({
	keepBookOffline: vi.fn(),
	stopKeepingOffline: vi.fn(async () => {}),
}));
vi.mock("@/services/connectors/streamed-book", () => ({
	...keep,
	storageReachOf: () => state.reach,
}));
vi.mock("@/services/db/hooks/use-connectors", () => ({
	connectorHooks: { useConnections: () => ({ data: [] }) },
}));
vi.mock("@/services/originals", () => ({ canKeepOriginals: () => true }));
vi.mock("@/services/sync/original-upload", () => ({
	getUploadView: () => (state.uploading ? { phase: "uploading" } : null),
	subscribeUploads: () => () => {},
	originalFileBytes: async () => 2_000_000,
}));

const { KeepOfflineRow, keepFailedMessage } = await import("../keep-offline-row");

const MB = 1024 * 1024;
const streamed = makeBook({
	id: "atlas",
	positionUnit: "page",
	sourceConnectorId: "c1",
	sourcePath: "comics/atlas.cbz",
	filePath: null,
});
const kept = { ...streamed, filePath: "originals/atlas.cbz" };

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});
beforeEach(() => {
	state.reach = "here";
	state.uploading = false;
	vi.clearAllMocks();
});

const toggle = () => view?.container.querySelector<HTMLElement>('[role="switch"]') ?? null;

describe("Keep offline in Book details", () => {
	it("holds its place while the connections load, and shows only for a connection set up here", async () => {
		state.reach = "checking";
		view = await render(<KeepOfflineRow book={streamed} />);
		expect(view.container.querySelector('[data-testid="reserved-card"]')).not.toBeNull();
		state.reach = "not-here";
		await view.rerender(<KeepOfflineRow book={{ ...streamed }} />);
		expect(view.container.innerHTML).toBe("");
		state.reach = "here";
		await view.rerender(<KeepOfflineRow book={{ ...streamed }} />);
		expect(view.text()).toContain("Reads from your storage as you go");
		expect(toggle()?.getAttribute("aria-checked")).toBe("false");
	});

	it("on downloads with its progress, and off before it is done stops the download", async () => {
		let signal: AbortSignal | undefined;
		keep.keepBookOffline.mockImplementation(
			(_book, options: { signal: AbortSignal; onProgress: (p: object) => void }) => {
				signal = options.signal;
				options.onProgress({ received: MB / 2, total: MB, copied: null });
				return new Promise(() => {});
			},
		);
		view = await render(<KeepOfflineRow book={streamed} />);
		await click(toggle() as HTMLElement);
		expect(view.text()).toContain("Downloading ·");
		expect(view.container.querySelector('[role="progressbar"]')).not.toBeNull();
		expect(toggle()?.getAttribute("aria-checked")).toBe("true");

		await click(toggle() as HTMLElement);
		expect(signal?.aborted).toBe(true);
		expect(view.text()).toContain("Reads from your storage as you go");
	});

	it("says once why it failed and that nothing was kept", async () => {
		keep.keepBookOffline.mockRejectedValue(new Error("SOURCE_UNREACHABLE"));
		view = await render(<KeepOfflineRow book={streamed} />);
		await click(toggle() as HTMLElement);
		await flush();
		expect(view.text()).toContain("Couldn't reach your storage. Nothing was kept.");
		expect(view.text()).not.toContain("Nothing was saved");
		expect(toggle()?.getAttribute("aria-checked")).toBe("false");
	});

	it("off frees a kept file, but not while its upload to sync runs", async () => {
		view = await render(<KeepOfflineRow book={kept} />);
		expect(toggle()?.getAttribute("aria-checked")).toBe("true");
		await click(toggle() as HTMLElement);
		expect(keep.stopKeepingOffline).toHaveBeenCalledWith("atlas");

		view.unmount();
		state.uploading = true;
		view = await render(<KeepOfflineRow book={kept} />);
		expect(toggle()?.hasAttribute("disabled")).toBe(true);
	});
});

describe("why Keep offline failed", () => {
	it("ends once on nothing kept, for any message", () => {
		expect(keepFailedMessage("IMPORT_TOO_LARGE")).toMatch(/[^.]\. Nothing was kept\.$/);
		expect(keepFailedMessage("IMPORT_TOO_LARGE")).not.toContain("Nothing was saved");
		expect(keepFailedMessage("IMPORT_TOO_LARGE")).not.toContain("Stream");
		expect(keepFailedMessage("COMIC_TOO_LARGE")).toBe(
			"This comic is too large to open. Nothing was kept.",
		);
		expect(keepFailedMessage("unknown")).toBe("The download didn't finish. Nothing was kept.");
	});
});
