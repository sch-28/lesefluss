import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StorageFile } from "@/services/connectors/storage-source";
import { click, type Rendered, render } from "@/test/render";
import type { ImportRequest } from "../import-sheet";

vi.mock("@/components/sheet-or-dialog", () => ({
	SheetOrDialog: (p: { open: boolean; title: string; children: ReactNode }) =>
		p.open ? (
			<section>
				<h2>{p.title}</h2>
				{p.children}
			</section>
		) : null,
}));
vi.mock("../../library-refresh-label", () => ({
	useLibraryRefreshLabel: () => "on open",
	watchCheckWhen: () => "when the library opens",
}));

const { ImportSheet } = await import("../import-sheet");

const fileOf = (name: string): StorageFile => ({
	kind: "file",
	key: name,
	name,
	size: 512 * 1024 ** 2,
	sourcePath: `comics/${name}`,
	href: name,
});

const folder: ImportRequest = {
	scope: "folder",
	files: [fileOf("1.cbz"), fileOf("2.cbz")],
	defaultName: "Fantastic Four",
	folderPath: "comics/",
};

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const labels = () =>
	[...(view?.container.querySelectorAll("button") ?? [])].map((b) => b.textContent);

describe("the import sheet (LESE-371)", () => {
	it("asks a folder import for every setting, as a collection card that streams", async () => {
		const onConfirm = vi.fn();
		view = await render(<ImportSheet request={folder} onCancel={() => {}} onConfirm={onConfirm} />);
		expect(view.text()).toContain("Import folder");
		expect(labels()).toEqual([
			"Collection",
			"Series",
			"Just books",
			"One card",
			"Shelf",
			"Stream",
			"Download · 1 GB",
			expect.anything(),
			"Cancel",
			"Import 2 books",
		]);
		expect(view.container.querySelector("input")?.value).toBe("Fantastic Four");
		expect(view.text()).toContain("Watch for new files");
		await click(view.getButton("Import 2 books"));
		expect(onConfirm).toHaveBeenCalledWith({
			name: "Fantastic Four",
			kind: "collection",
			display: "card",
			mode: "stream",
			watch: false,
		});
	});

	it("drops the name, the look and the watch for just books", async () => {
		view = await render(<ImportSheet request={folder} onCancel={() => {}} onConfirm={() => {}} />);
		await click(view.getButton("Just books"));
		expect(view.container.querySelector("input")).toBeNull();
		expect(view.text()).not.toContain("Show in library as");
		expect(view.text()).not.toContain("Watch for new files");
	});

	it("offers no watch for picked files, which start as just books", async () => {
		view = await render(
			<ImportSheet
				request={{ ...folder, scope: "picked", folderPath: null, files: [fileOf("1.cbz")] }}
				onCancel={() => {}}
				onConfirm={() => {}}
			/>,
		);
		expect(view.text()).toContain("Import books");
		expect(view.text()).not.toContain("Watch for new files");
		expect(view.getButton("Import 1 book").disabled).toBe(false);
		expect(view.container.querySelector("input")).toBeNull();
	});

	it("opened from a collection, asks only how to get the files and names where they go (LESE-426)", async () => {
		const onConfirm = vi.fn();
		view = await render(
			<ImportSheet request={folder} intoName="hickman" onCancel={() => {}} onConfirm={onConfirm} />,
		);
		expect(labels()).toEqual(["Stream", "Download · 1 GB", "Cancel", "Import 2 books"]);
		expect(view.text()).toContain("They join hickman.");
		expect(view.text()).not.toContain("Watch for new files");
		await click(view.getButton("Import 2 books"));
		expect(onConfirm).toHaveBeenCalledWith(
			expect.objectContaining({ mode: "stream", watch: false }),
		);
	});

	it("can't import a collection without a name", async () => {
		view = await render(
			<ImportSheet
				request={{ ...folder, defaultName: "  " }}
				onCancel={() => {}}
				onConfirm={() => {}}
			/>,
		);
		expect(view.getButton("Import 2 books").disabled).toBe(true);
	});
});
