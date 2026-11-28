import type { OriginalListResponse } from "@lesefluss/core";
import type React from "react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UNDO_WINDOW_MS } from "../../../pages/library/stats/use-undoable-delete";
import type { CloudStorage } from "../../../services/sync/cloud-storage";
import { type Rendered, render } from "../../../test/render";

const MIB = 1024 * 1024;
const storage: { current: CloudStorage | undefined } = { current: undefined };
const synced: { current: OriginalListResponse | undefined } = { current: undefined };
const stop = { mutateAsync: vi.fn(async (_sha: string) => {}) };
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("../../../services/db/hooks/use-cloud-storage", () => ({
	useCloudStorage: () => ({ data: storage.current }),
	useSyncedFiles: (enabled: boolean) => ({ data: enabled ? synced.current : undefined }),
	useStopSyncingFile: () => stop,
}));
vi.mock("@/components/toast", () => ({ toast }));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, className }: { children: React.ReactNode; className?: string }) => (
		<a href="/" className={className}>
			{children}
		</a>
	),
}));

const { CloudStorageSection } = await import("../cloud-storage");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	synced.current = undefined;
	stop.mutateAsync.mockReset();
	toast.success.mockReset();
	toast.error.mockReset();
	vi.useRealTimers();
});

const indicator = () =>
	view?.container.querySelector<HTMLElement>("[data-slot=progress-indicator]")?.className ?? "";

describe("CloudStorageSection", () => {
	it("renders nothing while usage is unknown", async () => {
		storage.current = { quota: null, notBackedUp: [], syncedFiles: null };
		view = await render(<CloudStorageSection />);
		expect(view.container.textContent).toBe("");
	});

	it("shows usage with a plain bar below 90%", async () => {
		storage.current = {
			quota: { usedBytes: 100 * MIB, quotaBytes: 500 * MIB },
			notBackedUp: [],
			syncedFiles: null,
		};
		view = await render(<CloudStorageSection />);
		expect(view.text()).toContain("100 MB of 500 MB used");
		expect(view.text()).toContain("20%");
		expect(indicator()).not.toMatch(/bg-warning|bg-destructive/);
		expect(view.container.querySelector("[role=progressbar]")?.getAttribute("aria-valuetext")).toBe(
			"100 MB of 500 MB used",
		);
	});

	it("turns amber from 90% and never rounds up to 100%", async () => {
		storage.current = {
			quota: { usedBytes: 499 * MIB, quotaBytes: 500 * MIB },
			notBackedUp: [],
			syncedFiles: null,
		};
		view = await render(<CloudStorageSection />);
		expect(view.text()).toContain("99%");
		expect(indicator()).toContain("bg-warning");
	});

	it("turns red and lists the books once one is refused", async () => {
		storage.current = {
			quota: { usedBytes: 400 * MIB, quotaBytes: 500 * MIB },
			notBackedUp: [{ id: "aaaaaaaa", title: "Dune" }],
			syncedFiles: null,
		};
		view = await render(<CloudStorageSection />);
		expect(indicator()).toContain("bg-destructive");
		expect(view.text()).toContain("Not backed up (1)");
		expect(view.text()).toContain("Dune");
	});

	it("lists the synced files with the server's numbers and a split of the usage", async () => {
		storage.current = {
			quota: { usedBytes: 1 * MIB, quotaBytes: 500 * MIB },
			notBackedUp: [],
			syncedFiles: null,
		};
		synced.current = {
			usedBytes: 455 * MIB,
			quotaBytes: 500 * MIB,
			originalBytes: 345 * MIB,
			files: [
				{ sha256: "a".repeat(64), bytes: 300 * MIB, title: "Atlas" },
				{ sha256: "b".repeat(64), bytes: 45 * MIB, title: "Brief" },
			],
		};
		view = await render(<CloudStorageSection />);
		expect(view.text()).toContain("455 MB of 500 MB used");
		expect(view.text()).toContain("Books and covers 110 MB · Synced files 345 MB");
		const items = [...view.container.querySelectorAll("li")].map((li) => li.textContent);
		expect(items).toEqual(["Atlas300 MBStop syncing", "Brief45 MBStop syncing"]);
		expect(view.text()).toContain("Stopping keeps the file on the devices that have it.");
	});

	it("stops syncing once the Undo window closes, with no confirm, and says so when that fails", async () => {
		storage.current = {
			quota: { usedBytes: 1 * MIB, quotaBytes: 500 * MIB },
			notBackedUp: [],
			syncedFiles: null,
		};
		synced.current = {
			usedBytes: 10 * MIB,
			quotaBytes: 500 * MIB,
			originalBytes: 5 * MIB,
			files: [{ sha256: "c".repeat(64), bytes: 5 * MIB, title: "Codex" }],
		};
		view = await render(<CloudStorageSection />);
		const button = view.container.querySelector<HTMLButtonElement>(
			"button[aria-label='Stop syncing Codex']",
		);
		if (!button) throw new Error("no Stop syncing button");
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		stop.mutateAsync.mockRejectedValueOnce(new Error("down"));
		await act(async () => button.click());
		expect(view.container.querySelector("[role=dialog], [role=alertdialog]")).toBeNull();
		expect(view.text()).not.toContain("Codex");
		expect(toast.success).toHaveBeenCalledWith('Stopped syncing "Codex"', {
			action: { label: "Undo", onClick: expect.any(Function) },
		});
		expect(stop.mutateAsync).not.toHaveBeenCalled();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
		});
		expect(stop.mutateAsync).toHaveBeenCalledWith("c".repeat(64));
		expect(toast.error).toHaveBeenCalledWith("Could not stop syncing. Try again.");
		expect(view.text()).toContain("Codex");
	});

	it("keeps syncing a file whose stop is undone", async () => {
		storage.current = {
			quota: { usedBytes: 1 * MIB, quotaBytes: 500 * MIB },
			notBackedUp: [],
			syncedFiles: null,
		};
		synced.current = {
			usedBytes: 10 * MIB,
			quotaBytes: 500 * MIB,
			originalBytes: 5 * MIB,
			files: [{ sha256: "d".repeat(64), bytes: 5 * MIB, title: "Dune" }],
		};
		view = await render(<CloudStorageSection />);
		const button = view.container.querySelector<HTMLButtonElement>(
			"button[aria-label='Stop syncing Dune']",
		);
		if (!button) throw new Error("no Stop syncing button");
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		await act(async () => button.click());
		await act(async () => toast.success.mock.calls[0][1].action.onClick());
		expect(view.text()).toContain("Dune");
		await act(async () => {
			await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
		});
		expect(stop.mutateAsync).not.toHaveBeenCalled();
	});

	it("opens with the last list while the server has not answered yet", async () => {
		storage.current = {
			quota: { usedBytes: 20 * MIB, quotaBytes: 500 * MIB },
			notBackedUp: [],
			syncedFiles: {
				usedBytes: 20 * MIB,
				quotaBytes: 500 * MIB,
				originalBytes: 8 * MIB,
				files: [{ sha256: "e".repeat(64), bytes: 8 * MIB, title: "Elegy" }],
			},
		};
		view = await render(<CloudStorageSection />);
		expect(view.text()).toContain("Books and covers 12 MB · Synced files 8 MB");
		expect(view.container.querySelector("button[aria-label='Stop syncing Elegy']")).not.toBeNull();
	});

	it("shows no synced files block while the server has none", async () => {
		storage.current = {
			quota: { usedBytes: 1 * MIB, quotaBytes: 500 * MIB },
			notBackedUp: [],
			syncedFiles: null,
		};
		synced.current = { usedBytes: 1 * MIB, quotaBytes: 500 * MIB, originalBytes: 0, files: [] };
		view = await render(<CloudStorageSection />);
		expect(view.text()).not.toContain("Synced files");
		expect(view.container.querySelector("button")).toBeNull();
	});
});
