import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FolderStats, StorageFile } from "@/services/connectors/storage-source";
import { type Rendered, render } from "@/test/render";
import { FileRow, FolderRow, PickAllRow } from "../entry-rows";
import { useInViewLoads } from "../use-in-view-loads";

/** An IntersectionObserver the test moves rows in and out of view with. */
class FakeObserver {
	static all: FakeObserver[] = [];
	observed = new Set<Element>();
	constructor(readonly callback: IntersectionObserverCallback) {
		FakeObserver.all.push(this);
	}
	observe(el: Element) {
		this.observed.add(el);
	}
	unobserve(el: Element) {
		this.observed.delete(el);
	}
	disconnect() {
		this.observed.clear();
	}
}

async function show(names: string[], isIntersecting = true) {
	await act(async () => {
		for (const io of FakeObserver.all) {
			const entries = [...io.observed]
				.filter((el) => names.some((name) => el.textContent?.includes(name)))
				.map((target) => ({ target, isIntersecting }) as IntersectionObserverEntry);
			if (entries.length) io.callback(entries, io as unknown as IntersectionObserver);
		}
	});
}

const fileOf = (name: string): StorageFile => ({
	kind: "file",
	key: name,
	name,
	size: 2 * 1024 * 1024,
	sourcePath: `comics/${name}`,
	href: name,
});

type Pending = { name: string; resolve: (cover: string | null) => void; reject: () => void };
let pending: Pending[] = [];
const loadCover = (name: string) =>
	new Promise<string | null>((resolve, reject) => {
		pending.push({ name, resolve, reject: () => reject(new Error("BROKEN_ARCHIVE")) });
	});

function Rows({ names, timeoutMs }: { names: string[]; timeoutMs?: number }) {
	const previews = useInViewLoads<string | null>(2, timeoutMs);
	return (
		<div>
			{names.map((name) => (
				<FileRow
					key={name}
					file={fileOf(name)}
					checked={false}
					inLibrary={false}
					disabled={false}
					onToggle={() => {}}
					preview={{
						ref: previews.observe(name, () => loadCover(name)),
						loaded: previews.get(name),
					}}
				/>
			))}
		</div>
	);
}

const rowOf = (container: HTMLElement, name: string) =>
	[...container.querySelectorAll<HTMLElement>('[data-testid="storage-file"]')].find((row) =>
		row.textContent?.includes(name),
	) as HTMLElement;

beforeEach(() => {
	pending = [];
	FakeObserver.all = [];
	vi.stubGlobal("IntersectionObserver", FakeObserver);
});
afterEach(() => vi.unstubAllGlobals());

describe("cover previews in the storage browser (LESE-363)", () => {
	it("loads only rows in view, two at a time, and the next once one settles", async () => {
		const names = ["1.cbz", "2.cbz", "3.cbz", "4.cbz"];
		await render(<Rows names={names} />);
		expect(pending).toEqual([]);
		await show(["1.cbz", "2.cbz", "3.cbz"]);
		expect(pending.map((p) => p.name)).toEqual(["1.cbz", "2.cbz"]);
		await act(async () => pending[0].resolve("data:image/png;base64,AA"));
		expect(pending.map((p) => p.name)).toEqual(["1.cbz", "2.cbz", "3.cbz"]);
	});

	it("drops a row that scrolled away before its turn", async () => {
		await render(<Rows names={["1.cbz", "2.cbz", "3.cbz"]} />);
		await show(["1.cbz", "2.cbz", "3.cbz"]);
		await show(["3.cbz"], false);
		await act(async () => pending[0].resolve(null));
		expect(pending.map((p) => p.name)).toEqual(["1.cbz", "2.cbz"]);
	});

	it("shows the cover once read, and the format icon in the same box when it cannot be read", async () => {
		const view = await render(<Rows names={["1.cbz", "2.cbz"]} />);
		const box = (name: string) => rowOf(view.container, name).querySelector(":scope > span");
		expect(box("1.cbz")?.className).toContain("h-10 w-7");
		expect(
			box("1.cbz")?.querySelector('[data-testid="storage-file-cover-loading"]'),
		).not.toBeNull();
		await show(["1.cbz", "2.cbz"]);
		await act(async () => {
			pending[0].resolve("data:image/png;base64,AA");
			pending[1].reject();
		});
		expect(box("1.cbz")?.querySelector("img")?.getAttribute("src")).toBe(
			"data:image/png;base64,AA",
		);
		expect(box("2.cbz")?.querySelector("img")).toBeNull();
		expect(box("2.cbz")?.querySelector("svg")).not.toBeNull();
		expect(box("2.cbz")?.className).toContain("h-10 w-7");
		const failed = rowOf(view.container, "2.cbz");
		expect(failed.querySelector("input")?.disabled).toBe(false);
		expect(failed.textContent).toContain("CBZ · 2 MB");
	});

	it("gives up on a stuck cover so the rows after it still load (LESE-372)", async () => {
		const view = await render(<Rows names={["1.cbz", "2.cbz", "3.cbz"]} timeoutMs={20} />);
		await show(["1.cbz", "2.cbz", "3.cbz"]);
		expect(pending.map((p) => p.name)).toEqual(["1.cbz", "2.cbz"]);
		await act(() => new Promise((resolve) => setTimeout(resolve, 40)));
		expect(pending.map((p) => p.name)).toEqual(["1.cbz", "2.cbz", "3.cbz"]);
		const box = rowOf(view.container, "1.cbz").querySelector(":scope > span");
		expect(box?.querySelector('[data-testid="storage-file-cover-loading"]')).toBeNull();
		expect(box?.querySelector("svg")).not.toBeNull();
	});

	it("queues every row where there is no IntersectionObserver", async () => {
		vi.stubGlobal("IntersectionObserver", undefined);
		await render(<Rows names={["1.cbz", "2.cbz", "3.cbz"]} />);
		expect(pending.map((p) => p.name)).toEqual(["1.cbz", "2.cbz"]);
		await act(async () => pending[0].resolve(null));
		expect(pending.map((p) => p.name)).toEqual(["1.cbz", "2.cbz", "3.cbz"]);
	});

	it("forgets a queued row that went away, and does not read a loaded one again", async () => {
		const view = await render(<Rows names={["1.cbz", "2.cbz", "3.cbz"]} />);
		await show(["1.cbz", "2.cbz", "3.cbz"]);
		await view.rerender(<Rows names={["1.cbz", "2.cbz"]} />);
		await act(async () => pending[0].resolve(null));
		await show(["1.cbz"], false);
		await show(["1.cbz"]);
		expect(pending.map((p) => p.name)).toEqual(["1.cbz", "2.cbz"]);
	});
});

describe("a folder row's size and count (LESE-363)", () => {
	const folder = { kind: "folder" as const, key: "f", name: "Saga", location: "comics/saga/" };

	function Folder({ stats }: { stats: () => Promise<FolderStats> }) {
		const loads = useInViewLoads<FolderStats>(2);
		return (
			<FolderRow
				folder={folder}
				stats={{ ref: loads.observe(folder.key, stats), loaded: loads.get(folder.key) }}
				disabled={false}
				onOpen={() => {}}
			/>
		);
	}

	it("counts a folder once its row comes into view, and says so when it cannot", async () => {
		const stats = vi.fn(async () => ({ bytes: 2048, books: 2, more: false }));
		const view = await render(<Folder stats={stats} />);
		expect(stats).not.toHaveBeenCalled();
		await show(["Saga"]);
		expect(view.text()).toContain("2 books · 2 KB");
		const failing = await render(<Folder stats={async () => Promise.reject(new Error("x"))} />);
		await show(["Saga"]);
		expect(failing.text()).toContain("Size unknown");
	});

	const statsRow = (loaded: Parameters<typeof FolderRow>[0]["stats"]) =>
		render(<FolderRow folder={folder} stats={loaded} disabled={false} onOpen={() => {}} />);

	it("keeps the sub line's place with a spinner while counting, then shows books and size once", async () => {
		const counting = await statsRow({ ref: () => {}, loaded: undefined });
		const slot = counting.container.querySelector('[data-testid="storage-folder-counting"]');
		expect(slot?.className).toContain("h-4");
		expect(slot?.querySelector('[aria-label="Counting"]')).not.toBeNull();
		expect(counting.container.querySelector('[data-testid="storage-folder-stats"]')).toBeNull();
		expect(counting.text()).not.toMatch(/book|item/);
		const done = await statsRow({
			ref: () => {},
			loaded: { status: "done", value: { bytes: 3 * 1024 ** 3, books: 1204, more: false } },
		});
		expect(done.text()).toContain("1,204 books · 3 GB");
		expect(
			done.container.querySelector('[data-testid="storage-folder-stats"]')?.className,
		).toContain("h-4");
		const capped = await statsRow({
			ref: () => {},
			loaded: { status: "done", value: { bytes: 1024 ** 3, books: 9000, more: true } },
		});
		expect(capped.text()).toContain("More than 9,000 books · over 1 GB");
	});

	it("shows a catalog's own count, and no sub line where none is known", async () => {
		const counted = await render(
			<FolderRow
				folder={{ ...folder, count: 1 }}
				stats={null}
				disabled={false}
				onOpen={() => {}}
			/>,
		);
		expect(counted.text()).toContain("1 item");
		const bare = await render(
			<FolderRow folder={folder} stats={null} disabled={false} onOpen={() => {}} />,
		);
		expect(bare.container.querySelector('[data-testid="storage-folder-stats"]')).toBeNull();
	});
});

describe("picking rows (LESE-403)", () => {
	let view: Rendered | undefined;
	afterEach(() => view?.unmount());
	it("cannot pick a file in the library, and says so", async () => {
		view = await render(
			<FileRow
				file={fileOf("1.cbz")}
				checked={false}
				inLibrary
				disabled={false}
				onToggle={() => {}}
				preview={null}
			/>,
		);
		const box = view.container.querySelector("input") as HTMLInputElement;
		expect(box.disabled).toBe(true);
		expect(view.container.textContent).toContain("In your library");
	});

	it("tells a shift-click from a plain one", async () => {
		const onToggle = vi.fn();
		view = await render(
			<FileRow
				file={fileOf("1.cbz")}
				checked={false}
				inLibrary={false}
				disabled={false}
				onToggle={onToggle}
				preview={null}
			/>,
		);
		const box = view.container.querySelector("input") as HTMLInputElement;
		const label = view.container.querySelector("label") as HTMLElement;
		// A label forwards its click to the box; only the press says whether shift was held.
		const press = (shiftKey: boolean) =>
			act(async () => {
				label.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, shiftKey }));
				box.dispatchEvent(new MouseEvent("click", { bubbles: true }));
			});
		await press(true);
		await press(false);
		expect(onToggle.mock.calls).toEqual([[true], [false]]);
	});

	it("shows select all checked, mixed or empty", async () => {
		for (const [state, checked, mixed] of [
			["all", true, false],
			["some", false, true],
			["none", false, false],
		] as const) {
			view?.unmount();
			view = await render(
				<PickAllRow state={state} busy={false} disabled={false} onToggle={() => {}} />,
			);
			const box = view.container.querySelector("input") as HTMLInputElement;
			expect([box.checked, box.indeterminate]).toEqual([checked, mixed]);
		}
	});
});
