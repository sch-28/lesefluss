import type { OriginalListResponse } from "@lesefluss/core";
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
	readers: [] as
		| { userId?: string; name: string; reaches: string[]; readsCloud?: boolean }[]
		| undefined,
	readersError: false,
	moveToConnection: vi.fn(async (_id: string, _c: string, _o: unknown) => "moved" as string),
	moveOutToDevice: vi.fn(async (_id: string, _o: unknown) => "moved" as string),
	moveOutToCloud: vi.fn(async (_id: string, _o: unknown) => "uploading" as string),
	moveBetweenConnections: vi.fn(
		async (_id: string, _c: string, _o: unknown, _p: unknown) => "moved" as string,
	),
	dropPendingLeave: vi.fn((_id: string) => {}),
	removeDeviceCopyOnceStored: vi.fn((_id: string, _sha: string) => {}),
	access: "store-and-remove" as string,
	downloadOriginalFile: vi.fn(async (_book: unknown, _o: unknown) => "attached" as string),
	keepBookOffline: vi.fn(async (_book: unknown, _o: unknown) => "attached" as string),
	moveNewBook: vi.fn(async (_id: string, _place: unknown) => {}),
}));
vi.mock("../../../services/files/moves", async (importOriginal) => {
	const real = await importOriginal<typeof import("../../../services/files/moves")>();
	return {
		...real,
		startMove: (...[book, move, deps]: Parameters<typeof real.startMove>) =>
			move.kind === "new-book"
				? env.moveNewBook(book.id, move.place)
				: real.startMove(book, move, deps),
	};
});
vi.mock("../../../services/sync/synced-files", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../services/sync/synced-files")>()),
	stopSyncingFile: (sha: string) => env.stop.mutateAsync(sha),
}));
vi.mock("../../../services/connectors/streamed-book", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../services/connectors/streamed-book")>()),
	keepBookOffline: env.keepBookOffline,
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
vi.mock("../../../services/files/move-out", () => ({
	moveOutToDevice: env.moveOutToDevice,
	moveOutToCloud: env.moveOutToCloud,
	moveBetweenConnections: env.moveBetweenConnections,
	dropPendingLeave: env.dropPendingLeave,
	removeDeviceCopyOnceStored: env.removeDeviceCopyOnceStored,
}));
vi.mock("../../../services/originals", () => ({ canKeepOriginals: () => true }));
vi.mock("../../../services/sync/original-download", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../services/sync/original-download")>()),
	downloadOriginalFile: env.downloadOriginalFile,
}));
vi.mock("../../../services/connectors/write-access", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../services/connectors/write-access")>()),
	writeAccess: { of: () => env.access },
}));

vi.mock("../../../services/db/hooks/use-cloud-storage", () => ({
	useCloudStorage: () => ({ data: undefined }),
	useSyncedFiles: (enabled: boolean) => ({
		data: enabled ? env.synced : undefined,
		isError: false,
		isFetching: false,
		refetch: vi.fn(),
	}),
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
vi.mock("../../../services/sync/session", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../services/sync/session")>()),
	SYNC_ENABLED: true,
}));
vi.mock("../../../services/connectors/file-location", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../services/connectors/file-location")>()),
	moveToYourStorage: env.moveToYourStorage,
	stopBeforeStored: env.stopBeforeStored,
}));

vi.mock("../../../services/connectors/storage-import", () => ({
	storageSourceFor: async () => ({
		root: "books/",
		list: async (location: string) => ({
			title: location,
			cursor: null,
			entries:
				location === "books/"
					? [{ kind: "folder", key: "books/new/", name: "new", location: "books/new/" }]
					: [],
		}),
	}),
}));

const { StoredInRow } = await import("../stored-in-row");
const { queryClient } = await import("../../../services/query-client");
const { keepOldFileNotice } = await import("../../../services/files/old-file-notices");
const { _resetMovesForTests } = await import("../../../services/files/moves");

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
	localStorage.clear();
	_resetMovesForTests();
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

describe("Original file (LESE-397.2)", () => {
	it("shows no row for a pasted text, a friend's copy or a removed book", async () => {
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
		const invalidate = vi.spyOn(queryClient, "invalidateQueries");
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

	it("keeps a move running when the row closes, and shows it again when it opens (LESE-413.2)", async () => {
		env.movesPlaces = true;
		env.connections = [other];
		let finish = () => {};
		env.moveToConnection.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = () => resolve("moved");
				}),
		);
		await show();
		await moveTo("connection:c2");
		await vi.waitFor(() => expect(env.moveToConnection).toHaveBeenCalled());
		view?.unmount();
		await show();
		expect(row()).toContain("Moving to Office bucket");
		await act(async () => finish());
		await flush();
		expect(row()).toContain("Original file");
		expect(env.moveToConnection).toHaveBeenCalledTimes(1);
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

describe("Move sheet into your own storage (LESE-412.4)", () => {
	const other = { ...bucket, id: "c2", label: "Office bucket" };
	const deviceSwitch = () =>
		view?.container.querySelector(
			'[role="switch"][aria-label="Remove the copy on this device"]',
		) as HTMLButtonElement | null;
	const confirmMove = async () => {
		const sheet = view?.container.querySelector("[data-testid=sheet]") as HTMLElement;
		await click(
			[...sheet.querySelectorAll("button")].find((b) => b.textContent === "Move") as HTMLElement,
		);
	};

	it("fetches a file that is only in Lesefluss cloud first, and removes the copy here by default", async () => {
		env.movesPlaces = true;
		env.connections = [other];
		env.synced = inCloud();
		await show({ ...pageBook, filePath: null });
		await click(view?.getButton("Move") as HTMLElement);
		expect(radio("connection:c2").disabled).toBe(false);
		expect(view?.text()).toContain("The file is downloaded here first.");
		await act(async () => radio("connection:c2").click());
		expect(deviceSwitch()?.getAttribute("aria-checked")).toBe("true");
		await confirmMove();
		await vi.waitFor(() => expect(env.moveToConnection).toHaveBeenCalled());
		expect(env.downloadOriginalFile).toHaveBeenCalledOnce();
		expect(env.moveToConnection).toHaveBeenCalledWith(
			"b1",
			"c2",
			expect.objectContaining({ keepDeviceCopy: false }),
		);
	});

	it("stores into the folder picked in the sheet, and removes this device's copy when switched on", async () => {
		env.movesPlaces = true;
		env.connections = [other];
		await show();
		await click(view?.getButton("Move") as HTMLElement);
		await act(async () => radio("connection:c2").click());
		expect(view?.text()).toContain("Folder: Top folder");
		expect(deviceSwitch()?.getAttribute("aria-checked")).toBe("false");
		await click(view?.getButton("Change folder in Office bucket") as HTMLElement);
		const folderRow = () =>
			[...(view?.container.querySelectorAll("button") ?? [])].find(
				(b) => b.textContent?.trim() === "new",
			);
		await vi.waitFor(() => expect(folderRow()).toBeTruthy());
		await click(folderRow() as HTMLElement);
		await vi.waitFor(() => expect(view?.getButton("Use this folder")).toBeTruthy());
		await flush();
		await click(view?.getButton("Use this folder") as HTMLElement);
		expect(view?.text()).toContain("Folder: new");
		await act(async () => deviceSwitch()?.click());
		await confirmMove();
		await vi.waitFor(() => expect(env.moveToConnection).toHaveBeenCalled());
		expect(env.downloadOriginalFile).not.toHaveBeenCalled();
		expect(env.moveToConnection).toHaveBeenCalledWith(
			"b1",
			"c2",
			expect.objectContaining({ folder: "books/new/", keepDeviceCopy: false }),
		);
	});

	it("starts a connection at the New books folder, as the New books sheet does (L-6)", async () => {
		const { setNewBooksPlace } = await import("../../../services/files/default-place");
		setNewBooksPlace({ kind: "connection", connectionId: "c2", folder: "books/new/" });
		try {
			env.movesPlaces = true;
			env.connections = [other];
			await show();
			await click(view?.getButton("Move") as HTMLElement);
			await act(async () => radio("connection:c2").click());
			await vi.waitFor(() => expect(view?.text()).toContain("Folder: new"));
			await confirmMove();
			await vi.waitFor(() => expect(env.moveToConnection).toHaveBeenCalled());
			expect(env.moveToConnection).toHaveBeenCalledWith(
				"b1",
				"c2",
				expect.objectContaining({ folder: "books/new/" }),
			);
		} finally {
			setNewBooksPlace({ kind: "device" });
		}
	});
});

describe("Move into Lesefluss cloud removes this device's copy when asked (D10)", () => {
	const deviceSwitch = () =>
		view?.container.querySelector(
			'[role="switch"][aria-label="Remove the copy on this device"]',
		) as HTMLButtonElement | null;
	const confirmMove = async () => {
		const sheet = view?.container.querySelector("[data-testid=sheet]") as HTMLElement;
		await click(
			[...sheet.querySelectorAll("button")].find((b) => b.textContent === "Move") as HTMLElement,
		);
	};

	it("uploads from this device and leaves the copy here for removal once stored", async () => {
		await show();
		await click(view?.getButton("Move") as HTMLElement);
		expect(deviceSwitch()).toBeNull();
		await act(async () => radio("cloud").click());
		expect(deviceSwitch()?.getAttribute("aria-checked")).toBe("false");
		await act(async () => deviceSwitch()?.click());
		await confirmMove();
		await vi.waitFor(() => expect(env.startOriginalUpload).toHaveBeenCalled());
		await vi.waitFor(() =>
			expect(env.removeDeviceCopyOnceStored).toHaveBeenCalledWith("b1", pageBook.sourceSha256),
		);
	});

	it("keeps the copy here when the switch stays off", async () => {
		await show();
		await click(view?.getButton("Move") as HTMLElement);
		await act(async () => radio("cloud").click());
		await confirmMove();
		await vi.waitFor(() => expect(env.startOriginalUpload).toHaveBeenCalled());
		expect(env.removeDeviceCopyOnceStored).not.toHaveBeenCalled();
	});

	it("removes a copy fetched only for the move by default when the book leaves a connection", async () => {
		env.movesPlaces = true;
		env.connections = [bucket];
		env.access = "store-and-remove";
		await show(storageBook);
		await click(view?.getButton("Move") as HTMLElement);
		await act(async () => radio("cloud").click());
		expect(deviceSwitch()?.getAttribute("aria-checked")).toBe("true");
		await confirmMove();
		expect(env.moveOutToCloud).toHaveBeenCalledWith(
			"b1",
			expect.objectContaining({ removeDeviceCopy: true }),
		);
	});
});

describe("Move out of your own storage (LESE-397.4)", () => {
	const other = { ...bucket, id: "c2", label: "Office bucket" };
	const sheetSwitch = () => view?.container.querySelector('[role="switch"]') as HTMLButtonElement;
	async function choose(id: string) {
		await click(view?.getButton("Move") as HTMLElement);
		await act(async () => radio(id).click());
	}
	async function confirm() {
		const sheet = view?.container.querySelector("[data-testid=sheet]") as HTMLElement;
		await click(
			[...sheet.querySelectorAll("button")].find((b) => b.textContent === "Move") as HTMLElement,
		);
	}

	beforeEach(() => {
		env.movesPlaces = true;
		env.connections = [bucket, other];
		env.access = "store-and-remove";
	});

	it("moves to this device, removing the old file only when ticked", async () => {
		await show(storageBook);
		await choose("device");
		expect(view?.text()).toContain("Remove it from My bucket");
		await act(async () => sheetSwitch().click());
		await confirm();
		expect(env.moveOutToDevice).toHaveBeenCalledWith(
			"b1",
			expect.objectContaining({ removeOld: true }),
		);
	});

	it("offers no removal while the current place is chosen, and moves to the cloud with the old file kept", async () => {
		await show(storageBook);
		await click(view?.getButton("Move") as HTMLElement);
		expect(sheetSwitch()).toBeNull();
		await act(async () => radio("cloud").click());
		await confirm();
		expect(env.moveOutToCloud).toHaveBeenCalledWith(
			"b1",
			expect.objectContaining({ removeOld: false }),
		);
	});

	it("keeps the old file, saying why, when its key can't remove it", async () => {
		env.access = "store-only";
		await show(storageBook);
		await choose("device");
		expect(sheetSwitch().disabled).toBe(true);
		expect(view?.text()).toContain("Its key can't remove files, so the old file stays there.");
		await confirm();
		expect(env.moveOutToDevice).toHaveBeenCalledWith(
			"b1",
			expect.objectContaining({ removeOld: false }),
		);
	});

	it("moves into another connection through the download", async () => {
		await show(storageBook);
		await choose("connection:c2");
		await confirm();
		expect(env.moveBetweenConnections).toHaveBeenCalledWith(
			"b1",
			"c2",
			expect.objectContaining({ removeOld: false }),
			expect.any(Function),
		);
		expect(env.moveToConnection).not.toHaveBeenCalled();
	});

	it("blocks the cloud for a friend whose copy can't read it there, not one the server says can", async () => {
		env.readers = [{ userId: "ben", name: "Ben", reaches: ["c1", "c2"] }];
		await show(storageBook);
		await click(view?.getButton("Move") as HTMLElement);
		expect(radio("cloud").disabled).toBe(true);
		expect(radio("device").disabled).toBe(true);
		expect(radio("connection:c2").disabled).toBe(false);
		view?.unmount();
		env.readers = [{ userId: "ben", name: "Ben", reaches: ["c1", "c2"], readsCloud: true }];
		await show(storageBook);
		await click(view?.getButton("Move") as HTMLElement);
		expect(radio("cloud").disabled).toBe(false);
	});

	it("says when the old file stayed, until dismissed", async () => {
		keepOldFileNotice({
			bookId: "b1",
			connectionId: "c1",
			key: "comics/old.pdf",
			reason: "refused",
		});
		await show(pageBook);
		expect(row()).toContain(
			"The old file stays in My bucket at comics/old.pdf: your key may not remove files there.",
		);
		await click(view?.getButton("Dismiss") as HTMLElement);
		expect(row()).not.toContain("The old file stays");
	});
});

describe("plain words for a place (LESE-413.7)", () => {
	it("offers Sign in to move instead of a sheet with nowhere to go while signed out (D9)", async () => {
		await show(pageBook, false);
		const link = [...(view?.container.querySelectorAll("a") ?? [])].find(
			(a) => a.textContent === "Sign in to move",
		);
		expect(link?.getAttribute("href")).toBe("/tabs/settings/sync");
		expect(view?.queryButton("Move")).toBeNull();
	});

	it("shows no sign-in note to a signed-in user", async () => {
		await show();
		await click(view?.getButton("Move") as HTMLElement);
		expect(view?.text()).not.toContain("You're signed out");
	});

	it("says where to move a file kept on another device", async () => {
		await show({ ...pageBook, filePath: null } as Book);
		expect(row()).toContain("Another of your devices. Move it from there.");
	});
});

describe("A text book's original (LESE-397.6)", () => {
	const TEXT_SHA = "e".repeat(64);
	const textBook = makeBook({
		id: "t1",
		title: "Gatsby",
		fileFormat: "epub",
		originalFormat: "epub",
		positionUnit: "word",
		filePath: `originals/${TEXT_SHA}.epub`,
		originalSha256: TEXT_SHA,
		sourceSha256: TEXT_SHA,
		originKey: "k1",
	});
	const textInCloud = (): OriginalListResponse => ({
		usedBytes: 120 * MIB,
		quotaBytes: 500 * MIB,
		originalBytes: 2 * MIB,
		textOriginalBytes: 2 * MIB,
		files: [{ sha256: TEXT_SHA, bytes: 2 * MIB, title: "Gatsby", yields: true }],
	});
	const friendReading = [
		{
			originKey: "k1",
			members: [
				{ identity: { userId: "ben", name: "Ben" }, isSelf: false },
				{ identity: { userId: "me", name: "Me" }, isSelf: true },
			],
		},
	];

	it("names the row Original file and never calls a synced text this device only", async () => {
		await show(textBook);
		expect(row()).toContain("Original file");
		expect(row()).toContain("This device. The book itself syncs to your other devices.");
		expect(row()).not.toContain("This device only");
		view?.unmount();
		await show(textBook, false);
		expect(row()).toContain("This device only");
	});

	it("calls a text too large to sync this device only", async () => {
		await show({ ...textBook, size: 21 * MIB });
		expect(row()).toContain("This device only");
		expect(row()).not.toContain("The book itself syncs");
	});

	it("names its place and moves it off Lesefluss cloud without asking who reads it", async () => {
		env.synced = textInCloud();
		env.buddyReads = friendReading;
		await show(textBook);
		expect(row()).toContain("Lesefluss cloud");
		await click(view?.getButton("Move") as HTMLElement);
		expect(view?.text()).not.toContain("Ben reads this book");
		expect(view?.text()).toContain(
			"Your other devices still read the book, but can't download its original.",
		);
		expect(radio("device").disabled).toBe(false);
	});

	it("offers Download original on a device without the file, and lands it as the book's original", async () => {
		env.synced = textInCloud();
		const elsewhere = { ...textBook, filePath: null, originalSha256: null } as Book;
		await show(elsewhere);
		await click(view?.getButton("Download original") as HTMLElement);
		expect(env.downloadOriginalFile).toHaveBeenCalledWith(elsewhere, expect.anything());
		expect(view?.text()).not.toContain("Nothing was kept");

		env.downloadOriginalFile.mockResolvedValueOnce("different");
		await click(view?.getButton("Download original") as HTMLElement);
		expect(view?.text()).toContain("The downloaded file isn't this book. Nothing was kept.");
	});

	it("offers no Download original once the book has its file", async () => {
		env.synced = textInCloud();
		await show(textBook);
		expect(view?.text()).not.toContain("Download original");
	});

	it("counts the space text books' originals hold as room for a page book's file", async () => {
		env.synced = {
			usedBytes: 450 * MIB,
			quotaBytes: 500 * MIB,
			originalBytes: 200 * MIB,
			textOriginalBytes: 200 * MIB,
			files: [],
		};
		await show(pageBook);
		await click(view?.getButton("Move") as HTMLElement);
		expect(view?.text()).not.toContain("Not enough space");
		expect(radio("cloud").disabled).toBe(false);
	});

	it("keeps Download original laid out while the list loads, enabled once the place is known", async () => {
		env.synced = undefined;
		const elsewhere = { ...textBook, filePath: null, originalSha256: null } as Book;
		await show(elsewhere);
		expect((view?.getButton("Download original") as HTMLButtonElement).disabled).toBe(true);
		env.synced = textInCloud();
		await show(elsewhere);
		expect((view?.getButton("Download original") as HTMLButtonElement).disabled).toBe(false);
	});

	it("downloads the original from the user's storage when it is kept there", async () => {
		env.synced = { ...textInCloud(), files: [], originalBytes: 0, textOriginalBytes: 0 };
		env.connections = [bucket];
		const placed = {
			...textBook,
			filePath: null,
			originalSha256: null,
			sourceConnectorId: bucket.id,
			sourcePath: "books/gatsby.epub",
		} as Book;
		await show(placed);
		expect(row()).toContain("My bucket");
		await click(view?.getButton("Download original") as HTMLElement);
		expect(env.keepBookOffline).toHaveBeenCalledWith(placed, expect.anything());
		expect(env.downloadOriginalFile).not.toHaveBeenCalled();
	});
});

describe("the move to the default place after import (LESE-397.5)", () => {
	const failed = (place: unknown, code: string) =>
		localStorage.setItem("lesefluss:new-book-move-failed:b1", JSON.stringify({ place, code }));

	it("says why the book stayed on this device and tries the same place again", async () => {
		env.connections = [bucket];
		const place = { kind: "connection", connectionId: "c1", folder: "comics/" };
		failed(place, "MOVE_WRITE_FAILED");
		await show();
		expect(row()).toContain("This device only");
		expect(row()).toContain(
			"Couldn't store it in My bucket: Your storage couldn't be reached or didn't take the file. It stays on this device.",
		);
		await click(view?.getButton("Try again") as HTMLElement);
		expect(env.moveNewBook).toHaveBeenCalledWith("b1", place);
	});

	it("names an offline stop and Lesefluss cloud as the place", async () => {
		failed({ kind: "cloud" }, "OFFLINE");
		await show();
		expect(row()).toContain("Couldn't store it in Lesefluss cloud: You were offline.");
	});

	it("drops the notice once the book is stored elsewhere", async () => {
		env.synced = inCloud();
		failed({ kind: "cloud" }, "OFFLINE");
		await show();
		expect(row()).not.toContain("Couldn't store it");
	});
});

describe("dismissing the stopped move (LESE-397.5)", () => {
	it("offers no Try again where it can't work, and Dismiss forgets the notice", async () => {
		localStorage.setItem(
			"lesefluss:new-book-move-failed:b1",
			JSON.stringify({ place: { kind: "cloud" }, code: "FILE_NOT_SYNCABLE" }),
		);
		await show();
		expect(view?.queryButton("Try again")).toBeNull();
		await click(view?.getButton("Dismiss") as HTMLElement);
		expect(row()).not.toContain("Couldn't store it");
		expect(localStorage.getItem("lesefluss:new-book-move-failed:b1")).toBeNull();
	});
});
