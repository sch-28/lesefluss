import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "@/test/book-fixture";
import { click, flush, render } from "@/test/render";

const link = vi.hoisted(() => ({ addFileToPageBook: vi.fn() }));
vi.mock("@/services/book-import/page-book-link", () => link);
vi.mock("@/services/book-import/sources/file-picker", () => ({
	pickFileFromPicker: async () => ({ name: "atlas.pdf", size: 10 }),
}));
vi.mock("@/services/originals", () => ({ canKeepOriginals: () => true }));
vi.mock("@tanstack/react-router", async (original) => ({
	...(await original<typeof import("@tanstack/react-router")>()),
	Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
		<a href={to}>{children}</a>
	),
}));

const sync = vi.hoisted(() => ({
	isLoggedIn: false,
	isOnline: true,
	pending: false,
	files: [] as { sha256: string; bytes: number; title: string }[],
}));
vi.mock("@/contexts/sync-context-value", () => ({
	useSyncContext: () => ({ isLoggedIn: sync.isLoggedIn }),
}));
vi.mock("@/services/social/cache", () => ({ useIsOnline: () => sync.isOnline }));
vi.mock("@/services/db/hooks/use-cloud-storage", () => ({
	useSyncedFiles: (enabled: boolean) => ({
		data:
			enabled && !sync.pending
				? { usedBytes: 0, quotaBytes: 0, originalBytes: 0, files: sync.files }
				: undefined,
		isLoading: sync.pending,
	}),
	useCloudStorage: () => ({ data: undefined, isLoading: sync.pending }),
}));
const download = vi.hoisted(() => {
	class DownloadStop extends Error {
		constructor(readonly failure: { kind: string; needed?: number; free?: number | null }) {
			super(failure.kind);
		}
	}
	return { DownloadStop, downloadOriginalFile: vi.fn() };
});
vi.mock("@/services/sync/original-download", () => download);
vi.mock("@/services/social/friends", () => ({
	useRelationships: () => ({ data: { friends: [] }, isPending: false }),
}));
vi.mock("@/services/db/hooks/use-connectors", () => ({
	connectorHooks: { useConnections: () => ({ data: [] }) },
}));

const { PagePlaceholder } = await import("../page-placeholder");

const SHA = "a".repeat(64);
const MB = 1024 * 1024;
const book = makeBook({ id: "atlas", positionUnit: "page", wordCount: 3_000, sourceSha256: SHA });
const show = () =>
	render(
		<PagePlaceholder
			book={book}
			position={1_000}
			pageCount={3}
			file={{ pages: null, away: { notConnected: null } }}
		/>,
	);

afterEach(() => {
	document.body.innerHTML = "";
	link.addFileToPageBook.mockReset();
	download.downloadOriginalFile.mockReset();
	sync.isLoggedIn = false;
	sync.isOnline = true;
	sync.pending = false;
	sync.files = [];
});

const synced = () => {
	sync.isLoggedIn = true;
	sync.files = [{ sha256: SHA, bytes: 180 * MB, title: "Atlas" }];
};
const alert = (view: Awaited<ReturnType<typeof show>>) =>
	view.container.querySelector("[role=alert]")?.textContent;

describe("a page book whose file is not on this device", () => {
	it("says so, shows the kept page and offers to add the file", async () => {
		const view = await show();
		expect(view.text()).toContain("This file isn't on this device");
		expect(view.text()).toContain("Your place, page 2 of 3, is kept.");
		expect(view.queryButton("Add the file")).not.toBeNull();
	});

	it("LESE-432.7: names the way from another device, for a book whose file Lesefluss cloud does not hold", async () => {
		const hint = (view: Awaited<ReturnType<typeof show>>) =>
			view.container.querySelector("[data-testid=pages-elsewhere]")?.textContent;
		expect(hint(await show()), "signed out there is no other device").toBeUndefined();
		sync.isLoggedIn = true;
		expect(hint(await show())).toContain("move it to Lesefluss cloud there");
		synced();
		expect(hint(await show())).toBeUndefined();
	});

	it("says a different file is not this book and offers another pick", async () => {
		link.addFileToPageBook.mockResolvedValue("different");
		const view = await show();
		await click(view.getButton("Add the file"));
		await flush();
		expect(view.container.querySelector("[role=alert]")?.textContent).toBe(
			"This is a different file, not this book. Nothing was changed.",
		);
		expect(view.queryButton("Choose another file")).not.toBeNull();
		expect(view.text()).toContain("page 2 of 3");
	});

	it("LESE-305: shows a book without a fingerprint the usual way, and hands its pick to Add the file", async () => {
		sync.isLoggedIn = true;
		sync.files = [{ sha256: SHA, bytes: 180 * MB, title: "Atlas" }];
		const halfMade = makeBook({ ...book, sourceSha256: null });
		link.addFileToPageBook.mockResolvedValue("attached");
		const view = await render(
			<PagePlaceholder
				book={halfMade}
				position={1_000}
				pageCount={3}
				file={{ pages: null, away: { notConnected: null } }}
			/>,
		);
		expect(view.text()).toContain("This file isn't on this device");
		expect(view.queryButton("Download · 180 MB")).toBeNull();
		await click(view.getButton("Add the file"));
		await flush();
		expect(link.addFileToPageBook).toHaveBeenCalledWith(
			halfMade,
			expect.anything(),
			expect.anything(),
		);
		expect(alert(view)).toBeUndefined();
	});

	it("says a file too large to add once, without the library's advice to stream", async () => {
		link.addFileToPageBook.mockRejectedValue(new Error("IMPORT_TOO_LARGE"));
		const view = await show();
		await click(view.getButton("Add the file"));
		await flush();
		expect(alert(view)).toBe("This file unpacks to more than can be imported. Nothing was saved.");
	});

	it("says a deleted book took no file", async () => {
		link.addFileToPageBook.mockResolvedValue("gone");
		const view = await show();
		await click(view.getButton("Add the file"));
		await flush();
		expect(view.container.querySelector("[role=alert]")?.textContent).toContain(
			"no longer in your library",
		);
	});

	it("names a book in the user's storage whose connection is not set up here, and keeps Add the file", async () => {
		const view = await render(
			<PagePlaceholder
				book={book}
				position={1_000}
				pageCount={3}
				file={{ pages: null, away: { notConnected: { label: "Home NAS" } } }}
			/>,
		);
		expect(view.text()).toContain("In your storage, not connected here");
		expect(view.text()).not.toContain("This file isn't on this device");
		expect(view.text()).toContain("Set up Home NAS on this device");
		expect(view.container.querySelector("a")?.getAttribute("href")).toBe("/tabs/settings/storage");
		expect(view.text()).toContain("Your place, page 2 of 3, is kept.");
		expect(view.queryButton("Add the file")).not.toBeNull();
	});

	it("shows nothing about the file while it is still found out where the pages come from", async () => {
		const view = await render(
			<PagePlaceholder
				book={book}
				position={1_000}
				pageCount={3}
				file={{ pages: null, away: null }}
			/>,
		);
		expect(view.text()).not.toContain("This file isn't on this device");
		expect(view.text()).not.toContain("not connected here");
	});

	it("shows the file being added while it copies", async () => {
		link.addFileToPageBook.mockReturnValue(new Promise(() => {}));
		const view = await show();
		await click(view.getButton("Add the file"));
		expect(view.container.querySelector("[role=status]")?.textContent).toContain("Adding the file");
		expect(view.queryButton("Add the file")).toBeNull();
	});
});

describe("downloading the synced copy", () => {
	it("offers Download with the size only when the file is synced", async () => {
		sync.isLoggedIn = true;
		const plain = await show();
		expect(plain.queryButton("Download · 180 MB")).toBeNull();
		document.body.innerHTML = "";
		synced();
		const view = await show();
		expect(view.queryButton("Download · 180 MB")).not.toBeNull();
		expect(view.queryButton("Add the file")).not.toBeNull();
	});

	it("shows no buttons while the synced list loads, so Add the file never changes its look", async () => {
		synced();
		sync.pending = true;
		const view = await show();
		expect(view.queryButton("Add the file")).toBeNull();
		expect(view.text()).toContain("page 2 of 3");
	});

	it("asks for a connection while offline", async () => {
		synced();
		sync.isOnline = false;
		const view = await show();
		expect(view.getButton("Connect to download").disabled).toBe(true);
	});

	it("LESE-306: keeps focus on the state's button after Download and after Cancel, and stacks the two offers", async () => {
		synced();
		download.downloadOriginalFile.mockReturnValue(new Promise(() => {}));
		const view = await show();
		const offers = view.getButton("Add the file").parentElement;
		expect(offers?.className).toContain("flex-col");
		expect(offers?.className).toContain("w-full");
		const pick = view.getButton("Download · 180 MB");
		pick.focus();
		await click(pick);
		expect(document.activeElement).toBe(view.getButton("Cancel"));
		await click(view.getButton("Cancel"));
		expect(document.activeElement).toBe(view.getButton("Download · 180 MB"));
	});

	it("shows the progress with Cancel, and Cancel returns to the offer", async () => {
		synced();
		let signal: AbortSignal | undefined;
		let report: (received: number, total: number) => void = () => {};
		download.downloadOriginalFile.mockImplementation(
			(_book, options: { signal: AbortSignal; onBytes: typeof report }) => {
				signal = options.signal;
				report = options.onBytes;
				return new Promise(() => {});
			},
		);
		const view = await show();
		await click(view.getButton("Download · 180 MB"));
		report(72 * MB, 180 * MB);
		await flush();
		expect(view.container.querySelector("[role=status]")?.textContent).toBe(
			"Downloading · 72 of 180 MB",
		);
		await click(view.getButton("Cancel"));
		expect(signal?.aborted).toBe(true);
		expect(view.queryButton("Download · 180 MB")).not.toBeNull();
		expect(alert(view)).toBeUndefined();
		expect(view.text()).toContain("page 2 of 3");
	});

	it.each([
		[{ kind: "mismatch" }, "The downloaded file isn't this book. Nothing was kept."],
		[
			{ kind: "space", needed: 180 * MB, free: 90 * MB },
			"Not enough space on this device: needs 180\u00a0MB, 90\u00a0MB free.",
		],
		[
			{ kind: "space", needed: 180 * MB, free: null },
			"Not enough space on this device: needs 180\u00a0MB.",
		],
		[{ kind: "network" }, "The download broke off. Nothing was kept."],
		[{ kind: "failed" }, "The download didn't finish. Nothing was kept."],
	])("says why it stopped (%o) and offers Try again", async (failure, message) => {
		synced();
		download.downloadOriginalFile.mockRejectedValue(new download.DownloadStop(failure));
		const view = await show();
		await click(view.getButton("Download · 180 MB"));
		await flush();
		expect(alert(view)).toBe(message);
		expect(view.queryButton("Try again")).not.toBeNull();
		expect(view.text()).toContain("page 2 of 3");
	});

	it("keeps every download state inside the fixed-height area under the heading", async () => {
		synced();
		let report: (received: number, total: number) => void = () => {};
		download.downloadOriginalFile.mockImplementationOnce(
			(_book, options: { onBytes: typeof report }) => {
				report = options.onBytes;
				return new Promise(() => {});
			},
		);
		const view = await show();
		const area = () => view.container.querySelector("[data-testid=pages-unavailable-state]");
		expect(area()?.className).toContain("min-h-24");
		expect(area()?.contains(view.getButton("Download · 180 MB"))).toBe(true);
		expect(
			area()?.contains(view.container.querySelector("[data-testid=page-placeholder-label]")),
		).toBe(false);
		await click(view.getButton("Download · 180 MB"));
		report(1 * MB, 180 * MB);
		await flush();
		expect(area()?.contains(view.container.querySelector("[role=status]"))).toBe(true);
		expect(area()?.contains(view.getButton("Cancel"))).toBe(true);
	});

	it("tries again from a failure, showing the progress again", async () => {
		synced();
		download.downloadOriginalFile.mockRejectedValueOnce(
			new download.DownloadStop({ kind: "network" }),
		);
		download.downloadOriginalFile.mockReturnValueOnce(new Promise(() => {}));
		const view = await show();
		await click(view.getButton("Download · 180 MB"));
		await flush();
		await click(view.getButton("Try again"));
		expect(download.downloadOriginalFile).toHaveBeenCalledTimes(2);
		expect(view.container.querySelector("[role=status]")?.textContent).toContain("Downloading");
		expect(alert(view)).toBeUndefined();
	});

	it("lets the button alone ask for a connection after an offline stop", async () => {
		synced();
		download.downloadOriginalFile.mockRejectedValue(new download.DownloadStop({ kind: "offline" }));
		const view = await show();
		await click(view.getButton("Download · 180 MB"));
		await flush();
		expect(alert(view)).toBe("The connection is gone. Nothing was kept.");
		document.body.innerHTML = "";
		sync.isOnline = false;
		const offline = await show();
		expect(offline.getButton("Connect to download").disabled).toBe(true);
		expect(alert(offline)).toBeUndefined();
	});

	it("drops the offer once the server no longer has the file", async () => {
		synced();
		download.downloadOriginalFile.mockRejectedValue(
			new download.DownloadStop({ kind: "not-synced" }),
		);
		const view = await show();
		await click(view.getButton("Download · 180 MB"));
		await flush();
		expect(alert(view)).toContain("isn't synced any more");
		expect(view.queryButton("Try again")).toBeNull();
		expect(view.queryButton("Add the file")).not.toBeNull();
	});
	describe("LESE-268.4: a buddy-read copy", () => {
		const copy = makeBook({ ...book, isCopy: true });
		const showCopy = () =>
			render(
				<PagePlaceholder
					book={copy}
					position={1_000}
					pageCount={3}
					file={{ pages: null, away: { notConnected: null } }}
				/>,
			);

		it("offers its friend's file to download, size unknown, signed in only", async () => {
			const signedOut = await showCopy();
			expect(signedOut.queryButton("Download")).toBeNull();
			document.body.innerHTML = "";
			sync.isLoggedIn = true;
			const view = await showCopy();
			expect(view.queryButton("Download")).not.toBeNull();
			expect(view.queryButton("Add the file")).not.toBeNull();
		});

		it("LESE-368.9: makes Get access the main action when access is what the copy lacks", async () => {
			sync.isLoggedIn = true;
			const variantOf = (view: Awaited<ReturnType<typeof show>>, name: string) =>
				view.getButton(name).getAttribute("data-variant");
			const view = await render(
				<PagePlaceholder
					book={{ ...copy, copyOwnerId: "owen", copyConnectorLabel: "Owen's comics" }}
					position={1_000}
					pageCount={3}
					file={{ pages: null, away: { notConnected: null, copyPlace: "needs-access" } }}
				/>,
			);
			expect(variantOf(view, "Get access")).toBe("default");
			expect(variantOf(view, "Add the file")).toBe("secondary");
			// One width for both (LESE-378); happy-dom lays nothing out, so the shared class stands in.
			const widthOf = (name: string) =>
				view
					.getButton(name)
					.className.split(" ")
					.filter((c) => /^(w-|max-w-)/.test(c));
			expect(widthOf("Get access")).toEqual(["w-60", "max-w-full"]);
			expect(view.getButton("Add the file").parentElement?.className).toContain("w-60");
			document.body.innerHTML = "";
			const plain = await showCopy();
			expect(variantOf(plain, "Download")).toBe("default");
		});

		it("offers no Download for a storage copy, whose file is never on the server (LESE-377)", async () => {
			sync.isLoggedIn = true;
			const placed = {
				...copy,
				copyOwnerId: "owen",
				copyConnectorId: "a1b2c3d4",
				copyPath: "comics/one.cbz",
				copyConnectorLabel: "Owen's comics",
			};
			for (const copyPlace of ["needs-access", "file-missing", "no-longer-shared"] as const) {
				const view = await render(
					<PagePlaceholder
						book={placed}
						position={1_000}
						pageCount={3}
						file={{ pages: null, away: { notConnected: null, copyPlace } }}
					/>,
				);
				expect(view.queryButton("Download")).toBeNull();
				expect(view.queryButton("Add the file")).not.toBeNull();
				document.body.innerHTML = "";
			}
		});

		it("downloads with the size the server names, and says when the friend's file is gone", async () => {
			sync.isLoggedIn = true;
			let report: (received: number, total: number) => void = () => {};
			download.downloadOriginalFile.mockImplementation(
				(_book, options: { onBytes: typeof report }) => {
					report = options.onBytes;
					return new Promise(() => {});
				},
			);
			const view = await showCopy();
			await click(view.getButton("Download"));
			expect(view.container.querySelector("[role=status]")?.textContent).toBe("Downloading…");
			report(72 * MB, 180 * MB);
			await flush();
			expect(view.container.querySelector("[role=status]")?.textContent).toBe(
				"Downloading · 72 of 180 MB",
			);

			document.body.innerHTML = "";
			download.downloadOriginalFile.mockRejectedValue(
				new download.DownloadStop({ kind: "not-synced" }),
			);
			const gone = await showCopy();
			await click(gone.getButton("Download"));
			await flush();
			expect(alert(gone)).toContain("Your friend's file isn't available");
			expect(gone.queryButton("Try again")).toBeNull();
		});
	});
});
