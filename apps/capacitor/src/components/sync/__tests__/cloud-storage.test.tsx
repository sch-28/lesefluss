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
const removeAll = { mutateAsync: vi.fn(async () => {}) };
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("../../../services/db/hooks/use-cloud-storage", () => ({
	useCloudStorage: () => ({ data: storage.current }),
	useSyncedFiles: (enabled: boolean) => ({ data: enabled ? synced.current : undefined }),
	useStopSyncingFile: () => stop,
	useRemoveTextOriginals: () => removeAll,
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
	removeAll.mutateAsync.mockReset();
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
		expect(view.text()).toContain("Books and covers 110 MB · Book files 345 MB");
		const items = [...view.container.querySelectorAll("li")].map((li) => li.textContent);
		expect(items).toEqual(["Atlas300 MBRemove", "Brief45 MBRemove"]);
		expect(view.text()).toContain("Removing keeps the file on the devices that have it.");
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
			"button[aria-label='Remove Codex from Lesefluss cloud']",
		);
		if (!button) throw new Error("no Remove button");
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		stop.mutateAsync.mockRejectedValueOnce(new Error("down"));
		await act(async () => button.click());
		expect(view.container.querySelector("[role=dialog], [role=alertdialog]")).toBeNull();
		expect(view.text()).not.toContain("Codex");
		expect(toast.success).toHaveBeenCalledWith('Removed "Codex" from Lesefluss cloud', {
			action: { label: "Undo", onClick: expect.any(Function) },
		});
		expect(stop.mutateAsync).not.toHaveBeenCalled();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
		});
		expect(stop.mutateAsync).toHaveBeenCalledWith("c".repeat(64));
		expect(toast.error).toHaveBeenCalledWith(
			"Could not remove the file from Lesefluss cloud. Try again.",
		);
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
			"button[aria-label='Remove Dune from Lesefluss cloud']",
		);
		if (!button) throw new Error("no Remove button");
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
		expect(view.text()).toContain("Books and covers 12 MB · Book files 8 MB");
		expect(
			view.container.querySelector("button[aria-label='Remove Elegy from Lesefluss cloud']"),
		).not.toBeNull();
	});

	it("shows no synced files block while the server has none", async () => {
		storage.current = {
			quota: { usedBytes: 1 * MIB, quotaBytes: 500 * MIB },
			notBackedUp: [],
			syncedFiles: null,
		};
		synced.current = { usedBytes: 1 * MIB, quotaBytes: 500 * MIB, originalBytes: 0, files: [] };
		view = await render(<CloudStorageSection />);
		expect(view.text()).not.toContain("Book files");
		expect(view.container.querySelector("button")).toBeNull();
	});

	describe("text books' originals (LESE-397.6)", () => {
		const withTextOriginals = () => {
			storage.current = {
				quota: { usedBytes: 1 * MIB, quotaBytes: 500 * MIB },
				notBackedUp: [],
				syncedFiles: null,
			};
			synced.current = {
				usedBytes: 100 * MIB,
				quotaBytes: 500 * MIB,
				originalBytes: 50 * MIB,
				textOriginalBytes: 20 * MIB,
				files: [
					{ sha256: "f".repeat(64), bytes: 30 * MIB, title: "Folio", yields: false },
					{ sha256: "g".repeat(64), bytes: 20 * MIB, title: "Gatsby", yields: true },
				],
			};
		};

		it("counts them apart as Originals and keeps them out of the book files list", async () => {
			withTextOriginals();
			view = await render(<CloudStorageSection />);
			expect(view.text()).toContain("Books and covers 50 MB · Book files 30 MB · Originals 20 MB");
			expect(view.text()).toContain("Originals20 MBRemove all");
			expect(
				view.container.querySelector("button[aria-label='Remove Gatsby from Lesefluss cloud']"),
			).toBeNull();
			expect(
				view.container.querySelector("button[aria-label='Remove Folio from Lesefluss cloud']"),
			).not.toBeNull();
		});

		it("shows no synced files block when only text books' originals are stored", async () => {
			withTextOriginals();
			const only = synced.current as OriginalListResponse;
			synced.current = { ...only, originalBytes: 20 * MIB, files: [only.files[1]] };
			view = await render(<CloudStorageSection />);
			expect(view.text()).toContain("Books and covers 80 MB · Originals 20 MB");
			expect(view.text()).not.toContain("Book files");
			expect(view.text()).toContain("Remove all");
		});

		it("removes them all once the Undo window closes, and says so when that fails", async () => {
			withTextOriginals();
			view = await render(<CloudStorageSection />);
			const button = view.container.querySelector<HTMLButtonElement>(
				"button[aria-label='Remove all originals']",
			);
			if (!button) throw new Error("no Remove all button");
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			removeAll.mutateAsync.mockRejectedValueOnce(new Error("down"));
			await act(async () => button.click());
			expect(view.text()).not.toContain("Remove all");
			expect(toast.success).toHaveBeenCalledWith("Removed the originals", {
				action: { label: "Undo", onClick: expect.any(Function) },
			});
			expect(removeAll.mutateAsync).not.toHaveBeenCalled();
			await act(async () => {
				await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
			});
			expect(removeAll.mutateAsync).toHaveBeenCalledOnce();
			expect(toast.error).toHaveBeenCalledWith("Could not remove the originals. Try again.");
			expect(view.text()).toContain("Remove all");
		});

		it("keeps them when the removal is undone", async () => {
			withTextOriginals();
			view = await render(<CloudStorageSection />);
			const button = view.container.querySelector<HTMLButtonElement>(
				"button[aria-label='Remove all originals']",
			);
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			await act(async () => button?.click());
			await act(async () => toast.success.mock.calls[0][1].action.onClick());
			expect(view.text()).toContain("Remove all");
			await act(async () => {
				await vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
			});
			expect(removeAll.mutateAsync).not.toHaveBeenCalled();
		});
	});
});
