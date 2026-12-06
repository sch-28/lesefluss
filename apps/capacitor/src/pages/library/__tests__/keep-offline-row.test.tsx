import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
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
	hasStoragePlace: () => true,
	storageReachOf: () => state.reach,
}));
vi.mock("@/services/db/hooks/use-connectors", () => ({
	connectorHooks: { useConnections: () => ({ data: [] }) },
}));
vi.mock("@/services/originals", () => ({ canKeepOriginals: () => true }));
const size = vi.hoisted(() => ({
	storageBytesOf: vi.fn(async () => ({ bytes: 0, isPartial: true })),
}));
vi.mock("@/services/connectors/collection-offline", () => size);
const toasts = vi.hoisted(() => ({
	success: vi.fn(),
	error: vi.fn(),
	loading: vi.fn(),
	dismiss: vi.fn(),
}));
vi.mock("@/components/toast", () => ({ toast: toasts }));
vi.mock("@/components/confirm-dialog", () => ({
	ConfirmDialog: (p: { open: boolean; title: string; onConfirm?: () => void }) =>
		p.open ? (
			<div>
				<p>{p.title}</p>
				<button type="button" onClick={p.onConfirm}>
					Download
				</button>
			</div>
		) : null,
}));
vi.mock("@/services/sync/original-upload", () => ({
	getUploadView: () => (state.uploading ? { phase: "uploading" } : null),
	subscribeUploads: () => () => {},
	originalFileBytes: async () => 2_000_000,
}));

const { KeepOfflineRow, keepFailedMessage, keepOffline, keepOfflineRuns } = await import(
	"../keep-offline-row"
);

const MB = 1024 * 1024;
const GB = 1024 * MB;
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
	keepOfflineRuns.reset();
});
beforeEach(() => {
	state.reach = "here";
	state.uploading = false;
	vi.clearAllMocks();
	size.storageBytesOf.mockResolvedValue({ bytes: 0, isPartial: true });
});

const toggle = () => view?.container.querySelector<HTMLElement>('[role="switch"]') ?? null;

describe("Keep offline in Book details", () => {
	it("holds its place while the connections load, and shows only for a connection set up here", async () => {
		state.reach = "checking";
		view = await render(<KeepOfflineRow book={streamed} />);
		expect(view.container.querySelector('[data-testid="reserved-card"]')).not.toBeNull();
		expect(
			view.container.querySelector("[data-testid=reserved-card] [inert]")?.textContent,
		).toContain("Keep offline");
		state.reach = "not-here";
		await view.rerender(<KeepOfflineRow book={{ ...streamed }} />);
		expect(view.container.innerHTML).toBe("");
		state.reach = "here";
		await view.rerender(<KeepOfflineRow book={{ ...streamed }} />);
		expect(view.text()).toContain("Streams as you read");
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
		expect(view.text()).toContain("Streams as you read");
	});

	it("says it is saving once the copy is at 100%, not a still 100% (LESE-372)", async () => {
		keepOfflineRuns.set(streamed.id, { kind: "adding", pct: 60 });
		view = await render(<KeepOfflineRow book={streamed} />);
		expect(view.text()).toContain("Adding the file · 60%");
		await act(async () => keepOfflineRuns.set(streamed.id, { kind: "adding", pct: 100 }));
		expect(view.text()).toContain("Saving…");
		expect(view.text()).not.toContain("100%");
		expect(view.container.querySelector(".animate-spin")).not.toBeNull();
	});

	it("while its collection's Download all holds it, shows on and can't start a second download", async () => {
		keepOfflineRuns.set(streamed.id, { kind: "inDownloadAll" });
		view = await render(<KeepOfflineRow book={streamed} />);
		expect(toggle()?.getAttribute("aria-checked")).toBe("true");
		expect(toggle()?.hasAttribute("disabled")).toBe(true);
		expect(view.text()).toContain("Download all in its collection is downloading it");
		await keepOffline(streamed, { confirmSize: async () => true, queryClient: new QueryClient() });
		expect(keep.keepBookOffline).not.toHaveBeenCalled();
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

describe("Keep offline's size and a download left behind (LESE-367)", () => {
	it("shows the size first and asks above about 1 GB before it downloads", async () => {
		size.storageBytesOf.mockResolvedValue({ bytes: 2 * GB, isPartial: false });
		keep.keepBookOffline.mockImplementation(() => new Promise(() => {}));
		view = await render(<KeepOfflineRow book={streamed} />);
		await flush();
		expect(view.text()).toContain("Keep offline · 2 GB");
		await click(toggle() as HTMLElement);
		await flush();
		expect(view.text()).toContain("Download 2 GB?");
		expect(keep.keepBookOffline).not.toHaveBeenCalled();
		await click(view.getButton("Download"));
		await flush();
		expect(keep.keepBookOffline).toHaveBeenCalled();
	});

	it("keeps downloading when Book details is left, says when it is done, and shows it again on return", async () => {
		let signal: AbortSignal | undefined;
		let done: (outcome: string) => void = () => {};
		keep.keepBookOffline.mockImplementation(
			(_book, options: { signal: AbortSignal; onProgress: (p: object) => void }) => {
				signal = options.signal;
				options.onProgress({ received: MB / 2, total: MB, copied: null });
				return new Promise((resolve) => {
					done = resolve;
				});
			},
		);
		view = await render(<KeepOfflineRow book={streamed} />);
		await click(toggle() as HTMLElement);
		await flush();
		view.unmount();
		view = await render(<KeepOfflineRow book={streamed} />);
		expect(view.text()).toContain("Downloading ·");
		view.unmount();
		view = undefined;
		expect(signal?.aborted).toBe(false);
		done("attached");
		await flush();
		expect(toasts.success).toHaveBeenCalledWith(
			`${streamed.title} is kept on this device`,
			expect.anything(),
		);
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
