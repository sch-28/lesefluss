import { describe, expect, it, vi } from "vitest";
import { libraryCommands } from "../commands";

describe("library commands (LESE-9.1)", () => {
	it("has a Search everywhere command that opens the library search", () => {
		const openSearch = vi.fn();
		const commands = libraryCommands({
			books: [],
			series: [],
			openBook: vi.fn(),
			openSeries: vi.fn(),
			openUrlImport: vi.fn(),
			openSearch,
			pasteFromClipboard: vi.fn(),
			isImporting: false,
		});
		const search = commands.find((c) => c.title === "Search everywhere");
		expect(search?.isSearchOnly).toBeUndefined();
		search?.run();
		expect(openSearch).toHaveBeenCalledOnce();
	});
});
