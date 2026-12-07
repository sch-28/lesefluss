import type { OriginalListResponse } from "@lesefluss/core";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UploadView } from "../../../services/sync/original-upload";
import { makeBook } from "../../../test/book-fixture";
import { click, flush, type Rendered, render } from "../../../test/render";

const MIB = 1024 * 1024;
const SHA = "a".repeat(64);
const synced: { current: OriginalListResponse | undefined } = { current: undefined };
const listFails = { current: false };
const refetchList = vi.fn();
const fileBytes: { current: () => Promise<number> } = { current: async () => 180 * MIB };
const stop = { mutateAsync: vi.fn(async () => {}), isPending: false };
const uploadView: { current: UploadView | null } = { current: null };
const service = vi.hoisted(() => ({
	startOriginalUpload: vi.fn(async () => {}),
	cancelOriginalUpload: vi.fn(async () => {}),
	forgetOriginalUpload: vi.fn(async () => {}),
	retryOriginalUpload: vi.fn(async () => {}),
}));

vi.mock("../../../services/db/hooks/use-cloud-storage", () => ({
	useCloudStorage: () => ({ data: undefined }),
	useSyncedFiles: (enabled: boolean) => ({
		data: enabled ? synced.current : undefined,
		isError: enabled && listFails.current,
		refetch: refetchList,
	}),
	useStopSyncingFile: () => stop,
}));
vi.mock("@/components/toast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("@/services/social/cache", () => ({ useIsOnline: () => true }));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, className }: { children: React.ReactNode; className?: string }) => (
		<a href="/" className={className}>
			{children}
		</a>
	),
}));
vi.mock("@/services/sync/original-upload", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../services/sync/original-upload")>()),
	...service,
	loadOriginalUploads: async () => {},
	originalFileBytes: () => fileBytes.current(),
	getUploadView: () => uploadView.current,
	subscribeUploads: () => () => {},
	dropStoredView: () => {},
}));

const { FileSyncRow, SyncRowBody } = await import("../file-sync-row");

const pageBook = makeBook({
	id: "b1",
	fileFormat: "pdf",
	positionUnit: "page",
	filePath: `originals/${SHA}.pdf`,
	originalSha256: SHA,
	sourceSha256: SHA,
	size: 0,
});

let view: Rendered | undefined;
beforeEach(() => {
	synced.current = { usedBytes: 100 * MIB, quotaBytes: 500 * MIB, originalBytes: 0, files: [] };
	uploadView.current = null;
	listFails.current = false;
	fileBytes.current = async () => 180 * MIB;
});
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.clearAllMocks();
});

async function show(isLoggedIn = true, book = pageBook) {
	view = await render(<FileSyncRow book={book} isLoggedIn={isLoggedIn} />);
	await flush();
	return view;
}
const theSwitch = () => view?.container.querySelector<HTMLButtonElement>("[role=switch]");

describe("FileSyncRow", () => {
	it("is not offered for a word book", async () => {
		await show(true, makeBook({ positionUnit: "word" }));
		expect(view?.container.textContent).toBe("");
	});

	it("offers the file with its own size and the free space, never the text length", async () => {
		await show();
		expect(view?.text()).toContain("Sync this file · 180 MB");
		expect(view?.text()).toContain("400 MB of 500 MB free");
		expect(theSwitch()?.getAttribute("aria-checked")).toBe("false");
		await click(theSwitch() as HTMLElement);
		expect(service.startOriginalUpload).toHaveBeenCalledWith(pageBook);
	});

	it("takes Synced and its size from the server's list; off forgets the local upload and removes the server copy", async () => {
		synced.current = {
			usedBytes: 190 * MIB,
			quotaBytes: 500 * MIB,
			originalBytes: 190 * MIB,
			files: [{ sha256: SHA, bytes: 190 * MIB, title: "T" }],
		};
		uploadView.current = { phase: "failed", bytes: 180 * MIB, reason: "stale" };
		await show();
		expect(view?.text()).toContain("Synced · 190 MB");
		expect(theSwitch()?.getAttribute("aria-checked")).toBe("true");
		await click(theSwitch() as HTMLElement);
		expect(service.forgetOriginalUpload).toHaveBeenCalledWith("b1");
		expect(stop.mutateAsync).toHaveBeenCalledWith(SHA);
		expect(service.cancelOriginalUpload).not.toHaveBeenCalled();
	});

	it("cancels an upload under way", async () => {
		uploadView.current = { phase: "uploading", bytes: 180 * MIB, sentBytes: 63 * MIB };
		await show();
		expect(view?.text()).toContain("Uploading · 63 of 180 MB");
		expect(view?.container.querySelector("[role=progressbar]")).not.toBeNull();
		await click(theSwitch() as HTMLElement);
		expect(service.cancelOriginalUpload).toHaveBeenCalledWith("b1", SHA);
	});

	it("says why it stopped, with Try again and Turn off", async () => {
		uploadView.current = { phase: "failed", bytes: 180 * MIB, reason: "The server said no." };
		await show();
		expect(view?.text()).toContain("Upload stopped");
		expect(view?.text()).toContain("The server said no.");
		await click(view?.getButton("Try again") as HTMLElement);
		expect(service.retryOriginalUpload).toHaveBeenCalledWith("b1");
		await click(view?.getButton("Turn off") as HTMLElement);
		expect(service.cancelOriginalUpload).toHaveBeenCalledWith("b1", SHA);
	});

	it("LESE-306: puts focus on the switch once Turn off has taken the failed upload's buttons away", async () => {
		const body = (state: React.ComponentProps<typeof SyncRowBody>["state"], disabled = false) => (
			<SyncRowBody
				state={state}
				disabled={disabled}
				onCheckedChange={() => {}}
				onRetry={() => {}}
				onTurnOff={() => {}}
			/>
		);
		const failed = { kind: "failed", bytes: 180 * MIB, reason: "The server said no." } as const;
		view = await render(body(failed));
		const turnOff = view.getButton("Turn off");
		turnOff.focus();
		await click(turnOff);
		await view.rerender(body(failed, true));
		await view.rerender(body({ kind: "off", bytes: 180 * MIB, space: null }));
		expect(document.activeElement).toBe(theSwitch());
	});

	it("LESE-306: keeps waiting for a button when the busy row dropped focus to the page", async () => {
		const body = (state: React.ComponentProps<typeof SyncRowBody>["state"], disabled = false) => (
			<SyncRowBody
				state={state}
				disabled={disabled}
				onCheckedChange={() => {}}
				onRetry={() => {}}
				onTurnOff={() => {}}
			/>
		);
		const failed = { kind: "failed", bytes: 180 * MIB, reason: "The server said no." } as const;
		view = await render(body(failed));
		const retry = view.getButton("Try again");
		retry.focus();
		await click(retry);
		(document.activeElement as HTMLElement | null)?.blur();
		await view.rerender(body(failed, true));
		await view.rerender(body({ kind: "off", bytes: 180 * MIB, space: null }));
		expect(document.activeElement).toBe(theSwitch());
	});

	it("shows a refusal with its numbers and the way to the storage list, switch off", async () => {
		uploadView.current = {
			phase: "refused",
			bytes: 180 * MIB,
			refusal: { needed: 180 * MIB, free: 45 * MIB, quota: 500 * MIB },
		};
		await show();
		expect(view?.text()).toContain("needs 180 MB, 45 MB free of 500 MB");
		expect(view?.text()).toContain("See what uses it");
		expect(theSwitch()?.getAttribute("aria-checked")).toBe("false");
	});

	it("tells a broken-off connection apart from being offline", async () => {
		uploadView.current = {
			phase: "paused",
			bytes: 180 * MIB,
			sentBytes: 8 * MIB,
			offline: false,
		};
		await show();
		expect(view?.text()).toMatch(/^Paused(?! ·)/);
		expect(view?.text()).toContain("Continues on its own in a moment.");
	});

	it("holds the switch until the server's list has answered", async () => {
		synced.current = undefined;
		await show();
		expect(theSwitch()?.disabled).toBe(true);
		expect(view?.text()).toContain("Checking your sync space");
	});

	it("offers Try again when the list did not answer", async () => {
		synced.current = undefined;
		listFails.current = true;
		await show();
		expect(theSwitch()?.disabled).toBe(true);
		expect(view?.text()).toContain("can't be checked right now");
		await click(view?.getButton("Try again") as HTMLElement);
		expect(refetchList).toHaveBeenCalled();
	});

	it("says when this device cannot read the file", async () => {
		fileBytes.current = async () => {
			throw new Error("gone");
		};
		await show();
		expect(theSwitch()?.disabled).toBe(true);
		expect(view?.text()).toContain("The file can't be read on this device.");
	});

	it("asks to sign in first", async () => {
		await show(false);
		expect(theSwitch()?.disabled).toBe(true);
		expect(view?.text()).toContain("Sign in to sync files");
	});
});
