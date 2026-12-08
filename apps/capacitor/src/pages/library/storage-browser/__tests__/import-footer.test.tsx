import { afterEach, describe, expect, it } from "vitest";
import type { StorageFile } from "@/services/connectors/storage-source";
import { type Rendered, render } from "@/test/render";
import { blockedReason, ImportFooter, pickedLine } from "../import-footer";

const fileOf = (name: string, size: number | null = 512 * 1024 ** 2): StorageFile => ({
	kind: "file",
	key: name,
	name,
	size,
	sourcePath: name,
	href: name,
});

const base = { picked: [], loading: false, hasFolders: false, isOpds: false };
const noop = () => {};

let view: Rendered | undefined;
afterEach(() => view?.unmount());

describe("the import footer (LESE-371)", () => {
	it("disables both buttons in an empty folder and says why on hover", async () => {
		expect(blockedReason({ files: [], loading: false, hasFolders: true })).toBe(
			"No books here to import. Open a folder to pick from it.",
		);
		view = await render(
			<ImportFooter {...base} files={[]} hasFolders onImportAll={noop} onImportPicked={noop} />,
		);
		expect(view.getButton("Import folder").disabled).toBe(true);
		expect(view.getButton("Import").disabled).toBe(true);
		expect(
			view.container.querySelector('[data-testid="storage-import-buttons"]')?.getAttribute("title"),
		).toBe("No books here to import. Open a folder to pick from it.");
	});

	it("is not blocked while the folder still loads", () => {
		expect(blockedReason({ files: [], loading: true, hasFolders: false })).toBeNull();
	});

	it("holds only the count and the two buttons", async () => {
		const files = [fileOf("1.cbz"), fileOf("2.cbz")];
		view = await render(
			<ImportFooter
				{...base}
				files={files}
				picked={[files[0]]}
				onImportAll={noop}
				onImportPicked={noop}
			/>,
		);
		const footer = view.container.querySelector('[data-testid="storage-import-footer"]');
		expect(footer?.querySelector('[role="status"]')?.textContent).toBe("1 picked · 512 MB");
		const labels = [...view.container.querySelectorAll("button")].map((b) => b.textContent ?? "");
		expect(labels).toEqual(["Import folder", "Import 1"]);
		expect(
			view.container.querySelector('[data-testid="storage-import-buttons"]')?.hasAttribute("title"),
		).toBe(false);
	});
});

describe("the picked count (LESE-403)", () => {
	it("says how many and how big, and over when some sizes are unknown", () => {
		expect(pickedLine([fileOf("1.cbz"), fileOf("2.cbz")])).toBe("2 picked · 1 GB");
		expect(pickedLine([fileOf("1.cbz"), fileOf("2.cbz", null)])).toBe("2 picked · over 512 MB");
		expect(pickedLine([fileOf("1.cbz", null)])).toBe("1 picked");
	});
});
