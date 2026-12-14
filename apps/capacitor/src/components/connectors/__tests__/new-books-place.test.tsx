import type React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "@/services/connectors/connections";
import { click, flush, type Rendered, render } from "@/test/render";

vi.mock("@/components/sheet-or-dialog", () => ({
	SheetOrDialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
		open ? <div data-testid="sheet">{children}</div> : null,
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

	it("picks a connection's folder with the folder picker", async () => {
		await show();
		await click(view?.getButton(/^New books go to/) as HTMLElement);
		await act(async () => radio("connection:c1").click());
		expect(view?.getButton("Save").disabled).toBe(true);
		await click(view?.getButton("Pick a folder in My bucket") as HTMLElement);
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
		expect(view?.text()).toContain("Folder: books/new/");
		await click(view?.getButton("Save") as HTMLElement);
		expect(newBooksPlace()).toEqual({
			kind: "connection",
			connectionId: "c1",
			folder: "books/new/",
		});
		expect(view?.text()).toContain("My bucket · books/new/");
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
