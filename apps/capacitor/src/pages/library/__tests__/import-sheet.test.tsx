import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Rendered } from "../../../test/render";

let pickerKind: "folder" | "files" = "folder";

vi.mock("../../../services/book-import", () => ({ batchPickerKind: () => pickerKind }));
vi.mock("@lesefluss/ui/drawer", () => {
	const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return {
		Drawer: Pass,
		DrawerContent: Pass,
		DrawerHeader: Pass,
		DrawerTitle: Pass,
		DrawerDescription: ({ children }: { children?: React.ReactNode }) => (
			<p data-testid="drawer-description">{children}</p>
		),
	};
});

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

// The menu reads the picker kind once, when the module loads.
async function renderMenu(
	kind: "folder" | "files",
	onPickReadingList = () => {},
	onPickStorage = () => {},
) {
	pickerKind = kind;
	vi.resetModules();
	const { render } = await import("../../../test/render");
	const { default: ImportSheet } = await import("../import-sheet");
	const noop = () => {};
	view = await render(
		<ImportSheet
			isOpen
			onClose={noop}
			onPickFile={noop}
			onPickFolder={noop}
			onPickClipboard={noop}
			onPickUrl={noop}
			onPickReadingList={onPickReadingList}
			onPickStorage={onPickStorage}
		/>,
	);
	return view.text();
}

describe("ImportSheet", () => {
	// Without one, the drawer logs a missing-Description warning for screen readers (LESE-421.2).
	it("describes the touch sheet for screen readers", async () => {
		vi.spyOn(window, "matchMedia").mockImplementation(
			(query) =>
				({
					matches: false,
					media: query,
					addEventListener: () => {},
					removeEventListener: () => {},
				}) as unknown as MediaQueryList,
		);
		await renderMenu("files");
		vi.restoreAllMocks();
		expect(view?.container.querySelector("[data-testid=drawer-description]")?.textContent).toBe(
			"Pick where the book comes from.",
		);
	});
});

describe("ImportSheet batch entry", () => {
	it("offers a folder where the picker opens one", async () => {
		const text = await renderMenu("folder");
		expect(text).toContain("Import folder");
		expect(text).toContain("Scan for books and pick what to keep");
		expect(text).not.toContain("Import multiple files");
	});

	it("offers several files where the picker selects files", async () => {
		const text = await renderMenu("files");
		expect(text).toContain("Import multiple files");
		expect(text).toContain("Select several books and pick what to keep");
		expect(text).not.toContain("Import folder");
	});
});

describe("ImportSheet reading list entry", () => {
	it("offers a .cbl import and starts it on tap", async () => {
		const onPick = vi.fn();
		const text = await renderMenu("folder", onPick);
		expect(text).toContain("Import reading order");
		const { click } = await import("../../../test/render");
		await click(view?.getButton(/Import reading order/) as HTMLButtonElement);
		expect(onPick).toHaveBeenCalledTimes(1);
	});
});

describe("ImportSheet storage entry (LESE-365)", () => {
	it("always offers From your storage, whatever the storage setting, and opens it on tap", async () => {
		const onPick = vi.fn();
		const text = await renderMenu("folder", () => {}, onPick);
		expect(text).toContain("From your storage");
		const { click } = await import("../../../test/render");
		await click(view?.getButton(/From your storage/) as HTMLButtonElement);
		expect(onPick).toHaveBeenCalledTimes(1);
	});
});
