import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Book, Collection } from "@/services/db/schema";
import { makeBook } from "@/test/book-fixture";
import { click, flush, type Rendered, render } from "@/test/render";
import type { DetailAction } from "../../_shared/detail-shell";

const run = vi.hoisted(() => ({
	keepCollectionOffline: vi.fn(),
	streamCollectionAgain: vi.fn(),
}));
vi.mock("@/services/connectors/collection-offline", async (original) => ({
	...(await original<typeof import("@/services/connectors/collection-offline")>()),
	...run,
}));
const connections = vi.hoisted(() => ({
	data: [{ id: "c1", connectedHere: true }] as { id: string; connectedHere: boolean }[] | undefined,
}));
vi.mock("@/services/db/hooks/use-connectors", () => ({
	connectorHooks: { useConnections: () => ({ data: connections.data }) },
}));
vi.mock("@/services/originals", () => ({ canKeepOriginals: () => true }));
const toasts = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }));
vi.mock("@/components/toast", () => ({ toast: toasts }));

const { useCollectionDownloadAll, collectionOfflineRuns } = await import(
	"../collection-download-all"
);
const { keepOfflineRuns } = await import("../keep-offline-row");
const { KeepRefused, StreamCheckFailed } = await import("@/services/connectors/collection-offline");

const comic = (id: string, filePath: string | null = null) =>
	makeBook({
		id,
		title: `Vol ${id}`,
		positionUnit: "page",
		sourceConnectorId: "c1",
		sourcePath: `comics/${id}.cbz`,
		filePath,
	});
const collection = {
	id: "col",
	name: "Saga",
	sourceConnectorId: "c1",
	sourcePath: "comics/",
} as Collection;

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	collectionOfflineRuns.reset();
	keepOfflineRuns.reset();
});
beforeEach(() => {
	vi.clearAllMocks();
	connections.data = [{ id: "c1", connectedHere: true }];
});

const asButton = (a: DetailAction) => (
	<button
		key={a.label}
		type="button"
		disabled={a.disabled || a.loading}
		data-loading={a.loading || undefined}
		onClick={a.onClick}
	>
		{a.label}
	</button>
);

/** The collection page's actions, the edit page's Stream all, then the status and the size dialog. */
function DownloadAll({ collection, books }: { collection: Collection; books: Book[] }) {
	const { actions, streamAll, status, dialog } = useCollectionDownloadAll(collection, books);
	return (
		<>
			{actions.length > 0 && <div data-testid="main">{actions.map(asButton)}</div>}
			{streamAll && <div data-testid="edit">{asButton(streamAll)}</div>}
			{status}
			{dialog}
		</>
	);
}

const button = (label: string) =>
	[...(view?.container.querySelectorAll("button") ?? [])].find((b) => b.textContent === label) ??
	null;
const mainText = () => view?.container.querySelector('[data-testid="main"]')?.textContent ?? "";
const editText = () => view?.container.querySelector('[data-testid="edit"]')?.textContent ?? "";

describe("Download all on a collection from the user's storage (LESE-362)", () => {
	it("shows only on a collection imported from storage with books there, as one button and no card (LESE-426)", async () => {
		view = await render(
			<DownloadAll collection={{ ...collection, sourceConnectorId: null }} books={[comic("1")]} />,
		);
		expect(view.container.innerHTML).toBe("");
		await view.rerender(<DownloadAll collection={collection} books={[makeBook({ id: "t" })]} />);
		expect(view.container.innerHTML).toBe("");
		await view.rerender(
			<DownloadAll collection={collection} books={[comic("1"), comic("2", "x")]} />,
		);
		expect(mainText()).toBe("Download all");
		await view.rerender(
			<DownloadAll collection={collection} books={[comic("1", "x"), comic("2", "x")]} />,
		);
		expect(button("Download all")).toBeNull();
		expect(mainText()).toBe("");
	});

	it("Download all says how many books it takes and stands apart as tonal (LESE-421.2)", async () => {
		const seen: { hint?: string; isTonal?: boolean }[] = [];
		function Probe({ books }: { books: Book[] }) {
			seen.push(useCollectionDownloadAll(collection, books).actions[0] ?? {});
			return null;
		}
		view = await render(<Probe books={[comic("1"), comic("2"), comic("3", "x")]} />);
		expect(seen.at(-1)).toMatchObject({ hint: "2 books", isTonal: true });
		await view.rerender(<Probe books={[comic("1"), comic("3", "x")]} />);
		expect(seen.at(-1)?.hint).toBe("1 book");
	});

	it("Stream all stays out of the main actions and is offered to the edit page whenever a book is downloaded (LESE-426)", async () => {
		view = await render(<DownloadAll collection={collection} books={[comic("1"), comic("2")]} />);
		expect(editText()).toBe("");
		await view.rerender(
			<DownloadAll collection={collection} books={[comic("1"), comic("2", "x")]} />,
		);
		expect(mainText()).toBe("Download all");
		expect(editText()).toBe("Stream all");
		await view.rerender(
			<DownloadAll collection={collection} books={[comic("1", "x"), comic("2", "x")]} />,
		);
		expect(mainText()).toBe("");
		expect(editText()).toBe("Stream all");
	});

	it("downloads the streamed books with progress, Cancel stops it, then lists the failures", async () => {
		let signal: AbortSignal | undefined;
		let finish: (result: object) => void = () => {};
		run.keepCollectionOffline.mockImplementation(
			(books: Book[], options: { signal: AbortSignal; onProgress: (p: object) => void }) => {
				signal = options.signal;
				options.onProgress({ done: 1, total: books.length, current: "Vol 2" });
				return new Promise((resolve) => {
					finish = resolve;
				});
			},
		);
		view = await render(
			<DownloadAll collection={collection} books={[comic("1"), comic("2"), comic("3", "x")]} />,
		);
		await click(button("Download all") as HTMLElement);
		expect(run.keepCollectionOffline.mock.calls[0][0].map((b: Book) => b.id)).toEqual(["1", "2"]);
		expect(view.text()).toContain("Downloading 2 of 2 · Vol 2");
		expect(view.container.querySelector('[role="progressbar"]')).not.toBeNull();
		expect(button("Download all")).toBeNull();
		await click(button("Cancel download") as HTMLElement);
		expect(signal?.aborted).toBe(true);
		finish({ succeeded: 1, failures: [{ item: comic("2"), reason: "No room." }], cancelled: true });
		await flush();
		expect(view.text()).toContain("1 book was not downloaded");
		expect(view.text()).toContain("Vol 2: No room.");
	});

	it("holds its books so nothing else downloads them twice, and leaves one kept on its own alone", async () => {
		let progress: (p: object) => void = () => {};
		let finish: (result: object) => void = () => {};
		run.keepCollectionOffline.mockImplementation(
			(_books: Book[], options: { onProgress: (p: object) => void }) => {
				progress = options.onProgress;
				return new Promise((resolve) => {
					finish = resolve;
				});
			},
		);
		keepOfflineRuns.set("1", { kind: "downloading", received: 0, total: 10 });
		view = await render(
			<DownloadAll collection={collection} books={[comic("1"), comic("2"), comic("3")]} />,
		);
		await click(button("Download all") as HTMLElement);
		expect(run.keepCollectionOffline.mock.calls[0][0].map((b: Book) => b.id)).toEqual(["2", "3"]);
		expect(keepOfflineRuns.get("1").kind).toBe("downloading");
		expect(keepOfflineRuns.get("2").kind).toBe("inDownloadAll");
		expect(keepOfflineRuns.get("3").kind).toBe("inDownloadAll");
		progress({ done: 1, total: 2, current: "Vol 3" });
		expect(keepOfflineRuns.get("2").kind).toBe("idle");
		expect(keepOfflineRuns.get("3").kind).toBe("inDownloadAll");
		finish({ succeeded: 2, failures: [], cancelled: false });
		await flush();
		expect(keepOfflineRuns.get("3").kind).toBe("idle");
	});

	it("holds its place while the connections load: the button shows, not yet tappable", async () => {
		connections.data = undefined;
		view = await render(<DownloadAll collection={collection} books={[comic("1")]} />);
		expect((button("Download all") as HTMLButtonElement).disabled).toBe(true);
	});

	it("drops the button once every book is on this device", async () => {
		view = await render(<DownloadAll collection={collection} books={[comic("1"), comic("2")]} />);
		expect(button("Download all")).not.toBeNull();
		await view.rerender(
			<DownloadAll collection={collection} books={[comic("1", "x"), comic("2", "x")]} />,
		);
		expect(button("Download all")).toBeNull();
	});

	it("a cancelled Download all ends without a toast", async () => {
		run.keepCollectionOffline.mockImplementation(
			(_books: Book[], options: { signal: AbortSignal }) =>
				new Promise((resolve) =>
					options.signal.addEventListener("abort", () =>
						resolve({ succeeded: 0, failures: [], cancelled: true }),
					),
				),
		);
		view = await render(<DownloadAll collection={collection} books={[comic("1")]} />);
		await click(button("Download all") as HTMLElement);
		await click(button("Cancel download") as HTMLElement);
		await flush();
		expect(toasts.success).not.toHaveBeenCalled();
		expect(button("Download all")).not.toBeNull();
	});

	it("says why a book was refused in the words of its own Keep offline row", async () => {
		run.keepCollectionOffline.mockImplementation(
			async (books: Book[], opts: { describeError: (err: unknown) => string }) => ({
				succeeded: 0,
				failures: [{ item: books[0], reason: opts.describeError(new KeepRefused("gone")) }],
				cancelled: false,
			}),
		);
		view = await render(<DownloadAll collection={collection} books={[comic("1")]} />);
		await click(button("Download all") as HTMLElement);
		await flush();
		expect(view.text()).toContain(
			"Vol 1: This book is no longer in your library, so nothing was kept.",
		);
	});

	it("shows why Download all did not start when the device has no room", async () => {
		run.keepCollectionOffline.mockRejectedValue(new Error("STORAGE_FULL"));
		view = await render(<DownloadAll collection={collection} books={[comic("1")]} />);
		await click(button("Download all") as HTMLElement);
		await flush();
		expect(view.container.querySelector('[role="alert"]')?.textContent).toContain(
			"Not enough free space",
		);
	});

	it("Stream all frees the kept books once none streams", async () => {
		run.streamCollectionAgain.mockResolvedValue({
			succeeded: 1,
			failures: [],
			cancelled: false,
			stayed: [],
		});
		view = await render(
			<DownloadAll collection={collection} books={[comic("1", "x"), comic("2", "x")]} />,
		);
		await click(button("Stream all") as HTMLElement);
		await flush();
		expect(run.streamCollectionAgain.mock.calls[0][0].map((b: Book) => b.id)).toEqual(["1", "2"]);
		expect(view.container.querySelector('[role="alert"]')).toBeNull();
	});

	it("hides Stream all once every kept book said it can't stream (LESE-391)", async () => {
		const books = [comic("1", "x"), comic("2", "x")];
		run.streamCollectionAgain.mockImplementation(async (kept: Book[]) => ({
			succeeded: 0,
			failures: [],
			cancelled: false,
			stayed: kept.map((item) => ({ item, why: "cbr" })),
		}));
		view = await render(<DownloadAll collection={collection} books={books} />);
		await click(button("Stream all") as HTMLElement);
		await flush();
		expect(
			view.container.querySelector('[data-testid="collection-offline-stayed"]'),
		).not.toBeNull();
		expect(button("Stream all")).toBeFalsy();
	});

	it("Stream all names a missing file or a needed login apart from an unreachable storage (LESE-395)", async () => {
		const books = [comic("1", "x"), comic("2", "x"), comic("3", "x")];
		const checkFailed = (code: string) => new StreamCheckFailed(new Error(code));
		run.streamCollectionAgain.mockImplementation(
			async (kept: Book[], opts: { describeError: (err: unknown) => string }) => ({
				succeeded: 0,
				failures: [
					{ item: kept[0], reason: opts.describeError(checkFailed("SOURCE_NOT_FOUND")) },
					{ item: kept[1], reason: opts.describeError(checkFailed("SOURCE_LOGIN_NEEDED")) },
					{ item: kept[2], reason: opts.describeError(checkFailed("SOURCE_UNREACHABLE")) },
				],
				cancelled: false,
				stayed: [],
			}),
		);
		view = await render(<DownloadAll collection={collection} books={books} />);
		await click(button("Stream all") as HTMLElement);
		await flush();
		const alert = view.container.querySelector('[role="alert"]')?.textContent;
		expect(alert).toContain(
			"Vol 1: The file is no longer in your storage, so it stays on this device.",
		);
		expect(alert).toContain(
			"Vol 2: Your storage needs a name and password, so it stays on this device.",
		);
		expect(alert).toContain(
			"Vol 3: Your storage could not be reached, so it stays on this device.",
		);
	});

	it("Stream all says how many books stayed and why, on the page or in a toast (LESE-391)", async () => {
		const books = [comic("1", "x"), comic("2", "x"), comic("3", "x")];
		run.streamCollectionAgain.mockImplementation(
			async (kept: Book[], opts: { describeError: (err: unknown) => string }) => ({
				succeeded: 0,
				failures: [{ item: kept[2], reason: opts.describeError(new Error("STREAM_CHECK_FAILED")) }],
				cancelled: false,
				stayed: [
					{ item: kept[0], why: "cbr" },
					{ item: kept[1], why: "too-large" },
				],
			}),
		);
		view = await render(<DownloadAll collection={collection} books={books} />);
		await click(button("Stream all") as HTMLElement);
		await flush();
		const stayed = view.container.querySelector('[data-testid="collection-offline-stayed"]');
		expect(stayed?.textContent).toContain("2 books stay on this device because they can't stream");
		expect(stayed?.textContent).toContain("Vol 1: a CBR comic can't be read from your storage");
		expect(stayed?.textContent).toContain(
			"Vol 2: the file is too large to read through from your storage",
		);
		expect(view.container.querySelector('[role="alert"]')?.textContent).toContain(
			"Vol 3: Your storage could not be reached, so it stays on this device.",
		);
		expect(toasts.warning).not.toHaveBeenCalled();
		expect(button("Stream all")).toBeTruthy();

		view.unmount();
		view = undefined;
		collectionOfflineRuns.reset();
		run.streamCollectionAgain.mockImplementation(async (kept: Book[]) => {
			view?.unmount();
			view = undefined;
			return {
				succeeded: 0,
				failures: [],
				cancelled: false,
				stayed: [{ item: kept[0], why: "no-ranges" }],
			};
		});
		view = await render(<DownloadAll collection={collection} books={books} />);
		await click(button("Stream all") as HTMLElement);
		await flush();
		expect(toasts.warning).toHaveBeenCalledWith(
			"Stream all in Saga finished. 1 book stays on this device because it can't stream. The collection lists why.",
		);
	});

	it("asks the size first and shows it while it downloads (LESE-367)", async () => {
		let confirmed: Promise<boolean> | undefined;
		run.keepCollectionOffline.mockImplementation(
			(
				_books: Book[],
				options: {
					confirmSize: (t: { bytes: number; isPartial: boolean }) => Promise<boolean>;
					onProgress: (p: object) => void;
				},
			) => {
				confirmed = options.confirmSize({ bytes: 3 * 1024 ** 2, isPartial: false });
				options.onProgress({ done: 0, total: 2, current: "Vol 1" });
				return new Promise(() => {});
			},
		);
		view = await render(<DownloadAll collection={collection} books={[comic("1"), comic("2")]} />);
		await click(button("Download all") as HTMLElement);
		await expect(confirmed).resolves.toBe(true);
		expect(view.text()).toContain("Downloading 1 of 2 (3 MB) · Vol 1");
	});

	it("goes on when the page is left, shows it again on return and says when it ends unseen", async () => {
		let signal: AbortSignal | undefined;
		let finish: (result: object) => void = () => {};
		run.keepCollectionOffline.mockImplementation(
			(books: Book[], options: { signal: AbortSignal; onProgress: (p: object) => void }) => {
				signal = options.signal;
				options.onProgress({ done: 0, total: books.length, current: "Vol 1" });
				return new Promise((resolve) => {
					finish = resolve;
				});
			},
		);
		const books = [comic("1"), comic("2")];
		view = await render(<DownloadAll collection={collection} books={books} />);
		await click(button("Download all") as HTMLElement);
		view.unmount();
		view = await render(<DownloadAll collection={collection} books={books} />);
		expect(view.text()).toContain("Downloading 1 of 2 · Vol 1");
		view.unmount();
		view = undefined;
		expect(signal?.aborted).toBe(false);
		finish({ succeeded: 2, failures: [], cancelled: false });
		await flush();
		expect(toasts.success).toHaveBeenCalledWith("Download all in Saga finished");
	});
});
