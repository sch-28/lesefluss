import type React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "@/services/connectors/connections";
import { click, flush, type Rendered, render } from "@/test/render";

vi.mock("@/components/sheet-or-dialog", () => ({
	SheetOrDialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
		open ? <div data-testid="sheet">{children}</div> : null,
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
		<a href={to}>{children}</a>
	),
}));
vi.mock("@/services/sync/session", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/services/sync/session")>()),
	SYNC_ENABLED: true,
}));
vi.mock("@/services/connectors/storage-import", () => ({
	storageSourceFor: async () => ({
		root: "books/",
		list: async (location: string) => ({
			title: location,
			cursor: null,
			entries:
				location === "books/"
					? [
							{ kind: "folder", key: "books/new/", name: "new", location: "books/new/" },
							{
								kind: "file",
								key: "books/a.pdf",
								name: "a.pdf",
								size: 1,
								sourcePath: "books/a.pdf",
								href: "books/a.pdf",
							},
						]
					: [],
		}),
	}),
}));

const { NewBooksPlaceRow } = await import("../new-books-place");
const { newBooksPlace, setNewBooksPlace } = await import("@/services/files/default-place");

const bucket = {
	id: "c1",
	kind: "s3",
	label: "My bucket",
	sharedBy: null,
	connectedHere: true,
} as Connection;

let view: Rendered | undefined;
beforeEach(() => {
	localStorage.clear();
	localStorage.setItem("lesefluss:connector-write:c1", "store-and-remove");
});
afterEach(() => {
	view?.unmount();
	view = undefined;
});

async function show(connections: Connection[] = [bucket], isSignedIn = true) {
	view = await render(
		<NewBooksPlaceRow connections={connections} isSignedIn={isSignedIn} serverMovesPlaces />,
	);
	await flush();
}
const radio = (id: string) =>
	view?.container.querySelector(`[role="radio"][value="${id}"]`) as HTMLButtonElement;

describe("New books go to (LESE-397.5)", () => {
	it("starts on this device and keeps Lesefluss cloud once saved", async () => {
		await show();
		expect(view?.text()).toContain("This device. For books you import from a file on this device.");
		await click(view?.getButton(/^New books go to/) as HTMLElement);
		await act(async () => radio("cloud").click());
		await click(view?.getButton("Save") as HTMLElement);
		expect(newBooksPlace()).toEqual({ kind: "cloud" });
		expect(view?.text()).toContain("Lesefluss cloud.");
	});

	it("says for a signed-in user which files also go to Lesefluss cloud (LESE-432.7)", async () => {
		await show();
		await click(view?.getButton(/^New books go to/) as HTMLElement);
		const sheet = view?.container.querySelector("[data-testid=sheet]")?.textContent;
		expect(sheet).toContain("still sync to your other devices");
		expect(sheet).toContain("Comics and scanned PDFs stay here.");
	});

	it("says why only this device can be chosen while signed out, with a way to sign in (LESE-413.7)", async () => {
		await show([bucket], false);
		await click(view?.getButton(/^New books go to/) as HTMLElement);
		const sheet = view?.container.querySelector("[data-testid=sheet]") as HTMLElement;
		expect(sheet.textContent).toContain("You're signed out, so files stay on this device.");
		expect(sheet.querySelector("a")?.getAttribute("href")).toBe("/tabs/settings/sync");
		expect(radio("cloud").disabled).toBe(true);
		expect(sheet.textContent).not.toContain("sync to your other devices");
		// The sign-in line says it once; the places add no sign-in sub lines (L-20).
		expect(sheet.textContent).not.toContain("Sign in to keep files");
		expect(sheet.textContent).not.toContain("Sign in to store books");
		expect(radio("connection:c1").disabled).toBe(true);
	});

	it("keeps Save off until the choice differs from the current place (L-49)", async () => {
		await show();
		await click(view?.getButton(/^New books go to/) as HTMLElement);
		expect(view?.getButton("Save").disabled).toBe(true);
		await act(async () => radio("cloud").click());
		expect(view?.getButton("Save").disabled).toBe(false);
		await act(async () => radio("device").click());
		expect(view?.getButton("Save").disabled).toBe(true);
	});

	it("lets a stored choice that cannot be used now go back to this device (L-49)", async () => {
		setNewBooksPlace({ kind: "cloud" });
		await show([bucket], false);
		await click(view?.getButton(/^New books go to/) as HTMLElement);
		expect(view?.getButton("Save").disabled).toBe(false);
		await click(view?.getButton("Save") as HTMLElement);
		expect(newBooksPlace()).toEqual({ kind: "device" });
	});

	it("starts a connection at its top folder, like the Move sheet (L-6)", async () => {
		await show();
		await click(view?.getButton(/^New books go to/) as HTMLElement);
		await act(async () => radio("connection:c1").click());
		expect(view?.text()).toContain("Folder: Top folder");
		await click(view?.getButton("Save") as HTMLElement);
		expect(newBooksPlace()).toEqual({ kind: "connection", connectionId: "c1", folder: "" });
	});

	it("picks a connection's folder with the folder picker", async () => {
		await show();
		await click(view?.getButton(/^New books go to/) as HTMLElement);
		await act(async () => radio("connection:c1").click());
		await click(view?.getButton("Change folder in My bucket") as HTMLElement);
		expect(view?.text()).not.toContain("a.pdf");
		const folderRow = () =>
			[...(view?.container.querySelectorAll("button") ?? [])].find((b) =>
				b.textContent?.includes("new"),
			);
		await vi.waitFor(() => expect(folderRow()).toBeTruthy());
		await click(folderRow() as HTMLElement);
		await vi.waitFor(() => expect(view?.text()).toContain("No folders in here."));
		await flush();
		await click(view?.getButton("Use this folder") as HTMLElement);
		expect(view?.text()).toContain("Folder: new");
		await click(view?.getButton("Save") as HTMLElement);
		expect(newBooksPlace()).toEqual({
			kind: "connection",
			connectionId: "c1",
			folder: "books/new/",
		});
		expect(view?.text()).toContain("My bucket · new");
	});

	it("reads a place at the connection's own folder as its top folder, not by the folder's name (LESE-417)", async () => {
		setNewBooksPlace({ kind: "connection", connectionId: "c1", folder: "books/" });
		await show();
		await vi.waitFor(() => expect(view?.text()).toContain("My bucket · Top folder."));
		await click(view?.getButton(/^New books go to/) as HTMLElement);
		expect(view?.text()).toContain("Folder: Top folder");
	});

	it("offers no connection that can't store books, with the reason", async () => {
		localStorage.setItem("lesefluss:connector-write:c1", "read-only");
		await show();
		await click(view?.getButton(/^New books go to/) as HTMLElement);
		expect(radio("connection:c1").disabled).toBe(true);
		expect(view?.text()).toContain("Read only: its key can't store books.");
	});

	it("shows the fallback to this device when the chosen connection is removed or turns read only", async () => {
		setNewBooksPlace({ kind: "connection", connectionId: "c1", folder: "books/" });
		await show([]);
		expect(view?.text()).toContain(
			"This device. The connection you chose can't store books here any more.",
		);
		view?.unmount();
		localStorage.setItem("lesefluss:connector-write:c1", "read-only");
		await show();
		expect(view?.text()).toContain("can't store books here any more");
	});
});
