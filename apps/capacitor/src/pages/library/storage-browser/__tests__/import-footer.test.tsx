import { afterEach, describe, expect, it } from "vitest";
import type { StorageFile } from "@/services/connectors/storage-source";
import { type Rendered, render } from "@/test/render";
import { footerHint, ImportFooter } from "../import-footer";

const fileOf = (name: string, size: number | null = 512 * 1024 ** 2): StorageFile => ({
	kind: "file",
	key: name,
	name,
	size,
	sourcePath: name,
	href: name,
});

const base = { picked: [], hasMore: false, loading: false, hasFolders: false };

let view: Rendered | undefined;
afterEach(() => view?.unmount());

describe("the import footer (LESE-365)", () => {
	it("says why nothing imports where a level holds only folders", async () => {
		expect(footerHint({ ...base, mode: "stream", files: [], hasFolders: true })).toEqual({
			text: "No books here to import. Open a folder to pick from it.",
			isBlocked: true,
		});
		view = await render(
			<ImportFooter
				{...base}
				mode="stream"
				onModeChange={() => {}}
				files={[]}
				hasFolders
				isOpds={false}
				onImportAll={() => {}}
				onImportPicked={() => {}}
			/>,
		);
		expect(view.text()).toContain("Open a folder to pick from it.");
		expect(view.getButton("Import folder as one collection").disabled).toBe(true);
	});

	it("shows the download's size: the picked files, else the folder", () => {
		const files = [fileOf("1.cbz"), fileOf("2.cbz"), fileOf("3.cbz")];
		expect(footerHint({ ...base, mode: "download", files }).text).toBe(
			"Kept on this device to read offline. This folder: 1.5 GB.",
		);
		expect(footerHint({ ...base, mode: "download", files, picked: [files[0]] }).text).toBe(
			"Kept on this device to read offline. 1 picked: 512 MB.",
		);
		expect(footerHint({ ...base, mode: "download", files, hasMore: true }).text).toBe(
			"Kept on this device to read offline. This folder: at least 1.5 GB.",
		);
	});

	it("keeps the labels short enough for one line on a phone", async () => {
		view = await render(
			<ImportFooter
				{...base}
				mode="stream"
				onModeChange={() => {}}
				files={[fileOf("1.cbz")]}
				isOpds={false}
				onImportAll={() => {}}
				onImportPicked={() => {}}
			/>,
		);
		const labels = [...view.container.querySelectorAll("button")].map((b) => b.textContent ?? "");
		expect(labels).toEqual(["Stream", "Download", "Import folder", "Import"]);
	});
});
