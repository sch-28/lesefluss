import type React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Book } from "../../../services/db/schema";
import { type Rendered, render } from "../../../test/render";
import type { FileSyncState } from "../file-sync-state";

const env = vi.hoisted(() => ({
	connections: [{ id: "c1", label: "My bucket", connectedHere: true }] as
		| { id: string; label: string; connectedHere: boolean }[]
		| undefined,
	sync: {
		state: { kind: "off", bytes: 10, space: null } as FileSyncState,
		isOnline: true,
		hasFileHere: true,
		isListed: true,
		isStored: false,
	},
	stopBeforeStored: vi.fn(async (_id: string, _sha: string) => "stopped" as "stopped" | "stored"),
	moveToYourStorage: vi.fn(async (_id: string, _o: unknown) => "moved" as string),
	startOriginalUpload: vi.fn(async (_book: unknown) => {}),
	refetch: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({ to, children, ...rest }: { to: string; children: React.ReactNode }) => (
		<a href={to} {...rest}>
			{children}
		</a>
	),
}));
vi.mock("../../../services/db/hooks/use-connectors", () => ({
	connectorHooks: { useConnections: () => ({ data: env.connections }) },
}));
vi.mock("../../../services/sync", () => ({ SYNC_ENABLED: true }));
vi.mock("../../../services/sync/original-upload", () => ({
	startOriginalUpload: env.startOriginalUpload,
	retryOriginalUpload: vi.fn(),
}));
vi.mock("../../../services/connectors/file-location", async (original) => ({
	...(await original<typeof import("../../../services/connectors/file-location")>()),
	stopBeforeStored: env.stopBeforeStored,
	moveToYourStorage: env.moveToYourStorage,
}));
vi.mock("../file-sync-row", () => ({
	useFileSyncState: () => ({
		...env.sync,
		syncedFiles: { isFetching: false, refetch: env.refetch },
	}),
	syncTitle: (state: FileSyncState) => state.kind,
	SyncRowSub: () => null,
}));

const { FileLocationRow } = await import("../file-location-row");

const book = {
	id: "b1",
	isCopy: false,
	positionUnit: "page",
	deleted: false,
	filePath: null,
	sourceConnectorId: "c1",
	sourcePath: "comics/part-7/1.cbz",
	sourceSha256: "aa",
} as unknown as Book;

let view: Rendered | undefined;
beforeEach(() => {
	env.connections = [{ id: "c1", label: "My bucket", connectedHere: true }];
	env.sync = {
		state: { kind: "synced", bytes: 10 },
		isOnline: true,
		hasFileHere: false,
		isListed: true,
		isStored: true,
	};
	env.stopBeforeStored.mockClear();
	env.moveToYourStorage.mockClear();
	env.moveToYourStorage.mockResolvedValue("moved");
});
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const radio = (value: string) =>
	view?.container.querySelector(`[role="radio"][value="${value}"]`) as HTMLButtonElement;
const show = async (loggedIn = true) => {
	view = await render(<FileLocationRow book={book} isLoggedIn={loggedIn} />);
};
const pick = async (value: string) => {
	await act(async () => {
		radio(value).click();
	});
};

describe("File location (LESE-270.5)", () => {
	it("offers a storage copy of a friend's book no folder or move actions (LESE-368.8)", async () => {
		const copy = {
			...book,
			isCopy: true,
			sourceConnectorId: null,
			sourcePath: null,
			copyConnectorId: "c1",
			copyPath: "comics/part-7/1.cbz",
			copyOwnerId: "owen",
		} as unknown as Book;
		view = await render(<FileLocationRow book={copy} isLoggedIn />);
		expect(view.container.innerHTML).toBe("");
	});

	it("shows a book read from your storage as using no sync space", async () => {
		env.sync = { ...env.sync, state: { kind: "off", bytes: 10, space: null }, isStored: false };
		await show();
		expect(radio("yours").getAttribute("aria-checked")).toBe("true");
		expect(view?.text()).toContain("Your storage · My bucket");
		expect(view?.text()).toContain("Uses no sync space.");
	});

	it("says a kept book's file is on this device too, as Keep offline does (LESE-367)", async () => {
		env.sync = { ...env.sync, state: { kind: "off", bytes: 10, space: null }, isStored: false };
		view = await render(
			<FileLocationRow book={{ ...book, filePath: "originals/1.cbz" }} isLoggedIn />,
		);
		expect(view.text()).toContain("Keep offline holds a copy on this device");
		expect(view.text()).not.toContain("Reads from your storage");
	});

	it("holds its place with its own card while the connections load", async () => {
		env.connections = undefined;
		view = await render(<FileLocationRow book={book} isLoggedIn />);
		expect(
			view.container.querySelector("[data-testid=reserved-card] [inert]")?.textContent,
		).toContain("File location");
	});

	it("chooses neither option while the server's list is still out", async () => {
		env.sync = { ...env.sync, state: { kind: "no-list", bytes: 10 }, isListed: false };
		await show();
		expect(radio("yours").getAttribute("aria-checked")).toBe("false");
		expect(radio("lesefluss").getAttribute("aria-checked")).toBe("false");
		await act(async () => {
			view?.getButton("Try again").click();
		});
		expect(env.refetch).toHaveBeenCalled();
	});

	it("moves a stored copy to your storage only through the checked move", async () => {
		await show();
		expect(radio("lesefluss").getAttribute("aria-checked")).toBe("true");
		await pick("yours");
		expect(env.stopBeforeStored).not.toHaveBeenCalled();
		expect(env.moveToYourStorage).toHaveBeenCalledWith("b1", expect.anything());
	});

	it("keeps the copy and says why when the file in your storage differs", async () => {
		env.moveToYourStorage.mockResolvedValue("different");
		await show();
		await pick("yours");
		expect(view?.container.querySelector('[role="alert"]')?.textContent).toContain(
			"The copy in Lesefluss storage stays.",
		);
	});

	it("says a refused move once, without the import's advice to stream", async () => {
		env.moveToYourStorage.mockRejectedValue(new Error("IMPORT_TOO_LARGE"));
		await show();
		await pick("yours");
		const alert = view?.container.querySelector('[role="alert"]')?.textContent ?? "";
		expect(alert).toMatch(/[^.]\. The copy in Lesefluss storage stays\.$/);
		expect(alert).not.toContain("Stream");
	});

	it("stops an upload that has not reached the server without checking anything", async () => {
		env.sync = {
			...env.sync,
			state: { kind: "uploading", bytes: 10, sentBytes: 2 },
			isStored: false,
			hasFileHere: true,
		};
		await show();
		await pick("yours");
		expect(env.stopBeforeStored).toHaveBeenCalledWith("b1", "aa");
		expect(env.moveToYourStorage).not.toHaveBeenCalled();
	});

	it("can't leave Lesefluss storage on a device without the connection, and says how to connect", async () => {
		env.connections = [{ id: "c1", label: "My bucket", connectedHere: false }];
		await show();
		expect(radio("yours").disabled).toBe(true);
		expect(view?.text()).toContain("Can be chosen on a device where this connection is set up.");
	});

	it("says the connection is missing here, with a way to set it up", async () => {
		env.connections = [{ id: "c1", label: "My bucket", connectedHere: false }];
		env.sync = { ...env.sync, state: { kind: "off", bytes: 10, space: null }, isStored: false };
		await show();
		expect(view?.text()).toContain("My bucket isn't set up on this device.");
		expect(view?.container.querySelector('a[href="/tabs/settings/storage"]')).not.toBeNull();
	});

	it("offers no Lesefluss copy when signed out", async () => {
		env.sync = { ...env.sync, state: { kind: "signed-out" }, isStored: false };
		await show(false);
		expect(radio("lesefluss")).toBeNull();
		expect(view?.text()).toContain("to keep a copy in Lesefluss storage too.");
	});
});
