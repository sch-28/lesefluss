import type { OriginalListResponse } from "@lesefluss/core";
import type { QueryClient } from "@tanstack/react-query";
import type React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Book } from "../../../services/db/schema";
import type { UploadView } from "../../../services/sync/original-upload";
import { makeBook } from "../../../test/book-fixture";
import { click, flush, type Rendered, render } from "../../../test/render";

const MIB = 1024 * 1024;
const SHA = "a".repeat(64);

const env = vi.hoisted(() => ({
	synced: undefined as OriginalListResponse | undefined,
	uploadView: null as UploadView | null,
	connections: [] as
		| { id: string; label: string; kind: string; sharedBy: string | null; connectedHere: boolean }[]
		| undefined,
	buddyReads: [] as unknown[],
	stop: { mutateAsync: vi.fn(async (_sha: string) => {}), isPending: false },
	startOriginalUpload: vi.fn(async (_book: unknown) => {}),
	cancelOriginalUpload: vi.fn(async (_id: string, _sha: string) => {}),
	forgetOriginalUpload: vi.fn(async (_id: string) => {}),
	retryOriginalUpload: vi.fn(async (_id: string) => {}),
	moveToYourStorage: vi.fn(async (_id: string, _o: unknown) => "moved" as string),
	stopBeforeStored: vi.fn(async (_id: string, _sha: string) => "stopped" as string),
	movesPlaces: false,
	readers: [] as { name: string; reaches: string[] }[] | undefined,
	readersError: false,
	moveToConnection: vi.fn(async (_id: string, _c: string, _o: unknown) => "moved" as string),
}));

vi.mock("../../../services/db/hooks/use-server-moves-places", () => ({
	useServerMovesPlaces: () => env.movesPlaces,
}));
vi.mock("../../../services/files/book-readers", () => ({
	useBookReaders: (_id: string, enabled: boolean) => ({
		data: enabled ? env.readers : undefined,
		isError: env.readersError,
	}),
}));
vi.mock("../../../services/files/move", () => ({ moveToConnection: env.moveToConnection }));
vi.mock("../../../services/connectors/write-access", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../services/connectors/write-access")>()),
	writeAccess: { of: () => "store-and-remove" },
}));

vi.mock("../../../services/db/hooks/use-cloud-storage", () => ({
	useCloudStorage: () => ({ data: undefined }),
	useSyncedFiles: (enabled: boolean) => ({
		data: enabled ? env.synced : undefined,
		isError: false,
		isFetching: false,
		refetch: vi.fn(),
	}),
	useStopSyncingFile: () => env.stop,
}));
vi.mock("../../../services/db/hooks/use-connectors", () => ({
	connectorHooks: { useConnections: () => ({ data: env.connections }) },
}));
vi.mock("../../../services/social/buddy-reads", () => ({
	useBuddyReads: (enabled: boolean) => ({ data: enabled ? env.buddyReads : undefined }),
}));
vi.mock("../../../services/social/cache", () => ({ useIsOnline: () => true }));
vi.mock("@tanstack/react-router", () => ({
	Link: ({
		to,
		children,
		className,
	}: {
		to: string;
		children: React.ReactNode;
		className?: string;
	}) => (
		<a href={to} className={className}>
			{children}
		</a>
	),
}));
vi.mock("../../../components/sheet-or-dialog", () => ({
	SheetOrDialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
		open ? <div data-testid="sheet">{children}</div> : null,
}));
vi.mock("../../../services/sync/original-upload", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../services/sync/original-upload")>()),
	startOriginalUpload: env.startOriginalUpload,
	cancelOriginalUpload: env.cancelOriginalUpload,
	forgetOriginalUpload: env.forgetOriginalUpload,
	retryOriginalUpload: env.retryOriginalUpload,
	loadOriginalUploads: async () => {},
	originalFileBytes: async () => 180 * MIB,
	getUploadView: () => env.uploadView,
	subscribeUploads: () => () => {},
	dropStoredView: () => {},
}));
vi.mock("../../../services/connectors/file-location", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../services/connectors/file-location")>()),
	moveToYourStorage: env.moveToYourStorage,
	stopBeforeStored: env.stopBeforeStored,
}));

const { StoredInRow } = await import("../stored-in-row");

const pageBook = makeBook({
	id: "b1",
	title: "Morning Star",
	fileFormat: "pdf",
	positionUnit: "page",
	filePath: `originals/${SHA}.pdf`,
	originalSha256: SHA,
	sourceSha256: SHA,
	originKey: "k1",
	size: 0,
});
const storageBook = {
	...pageBook,
	filePath: null,
	sourceConnectorId: "c1",
	sourcePath: "comics/morning-star.pdf",
} as Book;
const bucket = { id: "c1", label: "My bucket", kind: "s3", sharedBy: null, connectedHere: true };
const inCloud = (): OriginalListResponse => ({
	usedBytes: 190 * MIB,
	quotaBytes: 500 * MIB,
	originalBytes: 190 * MIB,
	files: [{ sha256: SHA, bytes: 190 * MIB, title: "Morning Star" }],
});

let view: Rendered | undefined;
beforeEach(() => {
	env.synced = { usedBytes: 100 * MIB, quotaBytes: 500 * MIB, originalBytes: 0, files: [] };
	env.uploadView = null;
	env.connections = [];
	env.buddyReads = [];
	env.movesPlaces = false;
	env.readersError = false;
	env.readers = [];
	env.moveToYourStorage.mockResolvedValue("moved");
	env.moveToConnection.mockResolvedValue("moved");
});
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.clearAllMocks();
});

async function show(book: Book = pageBook, isLoggedIn = true) {
	view = await render(<StoredInRow book={book} isLoggedIn={isLoggedIn} />);
	await flush();
	return view;
}
const row = () => view?.container.querySelector("[data-testid=stored-in]")?.textContent ?? "";
const radio = (id: string) =>
	view?.container.querySelector(`[role="radio"][value="${id}"]`) as HTMLButtonElement;
async function moveTo(id: string) {
	await click(view?.getButton("Move") as HTMLElement);
	await act(async () => radio(id).click());
	const sheet = view?.container.querySelector("[data-testid=sheet]") as HTMLElement;
	const confirm = [...sheet.querySelectorAll("button")].find((b) => b.textContent === "Move");
	await click(confirm as HTMLElement);
}

describe("Stored in (LESE-397.2)", () => {
	it("shows no row for a text book, a friend's copy or a removed book", async () => {
		for (const book of [
			makeBook({ positionUnit: "word" }),
			{ ...pageBook, isCopy: true },
			{ ...pageBook, deleted: true },
		]) {
			await show(book);
			expect(view?.container.textContent).toBe("");
			view?.unmount();
		}
		view = undefined;
	});

	it("names this device, and moves the file to Lesefluss cloud from the sheet", async () => {
		await show();
		expect(row()).toContain("This device only");
		await click(view?.getButton("Move") as HTMLElement);
		expect(view?.text()).toContain("Needs 180 MB, 400 MB left.");
		await moveTo("cloud");
		expect(env.startOriginalUpload).toHaveBeenCalledWith(pageBook);
	});

	it("follows the upload with its progress in the same row, and Cancel drops only an unfinished copy", async () => {
		await show();
		const idleBars = view?.container.querySelectorAll("[role=progressbar]").length;
		view?.unmount();
		env.uploadView = { phase: "uploading", bytes: 180 * MIB, sentBytes: 63 * MIB };
		await show();
		expect(row()).toContain("Moving to Lesefluss cloud");
		expect(row()).toContain("63 of 180 MB");
		expect(view?.container.querySelectorAll("[role=progressbar]").length).toBe(idleBars);
		await click(view?.getButton("Cancel") as HTMLElement);
		expect(env.stopBeforeStored).toHaveBeenCalledWith("b1", SHA);
	});

	it("names Lesefluss cloud with the space it uses, and leaving it frees the copy at once", async () => {
		env.synced = inCloud();
		await show();
		expect(row()).toContain("Lesefluss cloud · 190 MB of your 500 MB");
		await moveTo("device");
		expect(env.forgetOriginalUpload).toHaveBeenCalledWith("b1");
		expect(env.stop.mutateAsync).toHaveBeenCalledWith(SHA);
	});

	it("blocks this device while friends read the book from Lesefluss cloud, naming them", async () => {
		env.synced = inCloud();
		env.buddyReads = [
			{
				originKey: "k1",
				members: [
					{ identity: { userId: "ben", name: "Ben" }, isSelf: false },
					{ identity: { userId: "me", name: "Me" }, isSelf: true },
				],
			},
		];
		await show();
		await click(view?.getButton("Move") as HTMLElement);
		expect(view?.text()).toContain(
			"Ben reads this book from you and could not open it after the move.",
		);
		expect(radio("device").disabled).toBe(true);
	});

	it("says a failed move stopped and nothing was removed, with Try again", async () => {
		env.uploadView = { phase: "failed", bytes: 180 * MIB, reason: "The server said no." };
		await show();
		expect(view?.text()).toContain(
			"Move to Lesefluss cloud stopped: The server said no. Nothing was removed.",
		);
		await click(view?.getButton("Try again") as HTMLElement);
		expect(env.retryOriginalUpload).toHaveBeenCalledWith("b1");
	});

	it("names the connection and path, or says it isn't set up here with a way to set it up", async () => {
		env.connections = [bucket];
		await show(storageBook);
		expect(row()).toContain("My bucket · comics/morning-star.pdf");
		view?.unmount();
		env.connections = [{ ...bucket, connectedHere: false }];
		await show(storageBook);
		expect(row()).toContain("My bucket, not set up on this device.");
		expect(view?.container.querySelector('a[href="/tabs/settings/storage"]')).not.toBeNull();
		view?.unmount();
		env.connections = [];
		await show(storageBook);
		expect(row()).toContain("not set up on this device.");
	});

	it("moves a book in Lesefluss cloud to the connection that holds its file only through the check", async () => {
		env.connections = [bucket];
		env.synced = inCloud();
		await show(storageBook);
		expect(row()).toContain("Lesefluss cloud");
		await moveTo("connection:c1");
		expect(env.stopBeforeStored).not.toHaveBeenCalled();
		expect(env.moveToYourStorage).toHaveBeenCalledWith("b1", expect.anything());
	});

	it("keeps the copy in Lesefluss cloud and says why when the file in the connection differs", async () => {
		env.connections = [bucket];
		env.synced = inCloud();
		env.moveToYourStorage.mockResolvedValue("different");
		await show(storageBook);
		await moveTo("connection:c1");
		expect(view?.container.querySelector('[role="alert"]')?.textContent).toContain(
			"The copy in Lesefluss cloud stays.",
		);
	});
});

describe("Move into your own storage (LESE-397.3)", () => {
	const other = { ...bucket, id: "c2", label: "Office bucket" };

	it("moves this device's file into a connection, keeping it on this device", async () => {
		env.movesPlaces = true;
		env.connections = [other];
		await show();
		const invalidate = vi.spyOn(view?.queryClient as QueryClient, "invalidateQueries");
		await moveTo("connection:c2");
		expect(env.moveToConnection).toHaveBeenCalledWith(
			"b1",
			"c2",
			expect.objectContaining({ keepDeviceCopy: true }),
		);
		expect(view?.container.querySelector('[role="alert"]')).toBeNull();
		// The row then reads the book's new place.
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ["books"] });
	});

	it("says a failed move left the book where it was, and Try again starts it once more", async () => {
		env.movesPlaces = true;
		env.connections = [other];
		env.moveToConnection.mockRejectedValueOnce(new Error("MOVE_MISMATCH"));
		await show();
		await moveTo("connection:c2");
		const alert = view?.container.querySelector('[role="alert"]')?.textContent ?? "";
		expect(alert).toContain("didn't match");
		expect(alert).toContain("nothing was removed there");
		await click(view?.getButton("Try again") as HTMLElement);
		expect(env.moveToConnection).toHaveBeenCalledTimes(2);
		expect(view?.container.querySelector('[role="alert"]')).toBeNull();
	});

	it("blocks a connection friends who read the book can't reach, naming them", async () => {
		env.movesPlaces = true;
		env.connections = [other];
		env.readers = [{ name: "Ben", reaches: ["c1"] }];
		await show();
		await click(view?.getButton("Move") as HTMLElement);
		expect(view?.text()).toContain(
			"Ben reads this book from you and could not open it after the move.",
		);
		expect(radio("connection:c2").disabled).toBe(true);
	});

	it("blocks every connection when this opening's lookup failed, whatever an earlier one said", async () => {
		env.movesPlaces = true;
		env.connections = [other];
		env.readers = [];
		env.readersError = true;
		await show();
		await click(view?.getButton("Move") as HTMLElement);
		expect(view?.text()).toContain("Couldn't check who reads this book from you.");
		expect(radio("connection:c2").disabled).toBe(true);
	});
});
