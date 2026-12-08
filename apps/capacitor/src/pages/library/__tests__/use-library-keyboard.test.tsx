import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Series } from "../../../services/db/schema";
import { makeBook } from "../../../test/book-fixture";
import { type Rendered, render } from "../../../test/render";
import type { libraryKeyCommands } from "../commands";
import { buildLibraryItems } from "../sort-filter";
import type { UseLibrarySelection } from "../use-library-selection";

type KeyInput = Parameters<typeof libraryKeyCommands>[0];
let keys: KeyInput;
vi.mock("../commands", () => ({
	libraryKeyCommands: (input: KeyInput) => {
		keys = input;
		return [];
	},
}));
vi.mock("../../../commands/registry", () => ({ useRegisterCommands: () => {} }));
vi.mock("../virtual-book-grid", () => ({ useGridColumns: () => 1 }));

const { useLibraryKeyboard } = await import("../use-library-keyboard");

const gifted = { id: "s1", title: "Gifted", author: null } as Series;
const book = makeBook({ id: "b1", title: "Book" });
const items = buildLibraryItems([book], [gifted], new Map(), 0);

function fakeSelection(over: Partial<UseLibrarySelection>): UseLibrarySelection {
	return {
		isSelecting: true,
		isRunning: false,
		picked: [],
		pickedSeries: [],
		toggle: vi.fn(),
		toggleSeries: vi.fn(),
		exit: vi.fn(),
		run: vi.fn(async () => {}),
		openSheet: vi.fn(),
		...over,
	} as unknown as UseLibrarySelection;
}

function Harness({ selection }: { selection: UseLibrarySelection }) {
	useLibraryKeyboard({
		items,
		groups: null,
		collapsed: new Set(),
		viewMode: "list",
		selection,
		search: { canSearch: true, isActive: false, focus: () => {}, clear: () => {} },
		canGroup: false,
		openGroupBy: () => {},
		openItem: vi.fn(),
	});
	return null;
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

async function focusSeries() {
	await act(async () => keys.move("next"));
	if (!keys.hasFocusedBook && keys.hasFocusedItem) return;
	await act(async () => keys.move("next"));
}

describe("useLibraryKeyboard with series", () => {
	it("Enter while selecting toggles the focused series", async () => {
		const selection = fakeSelection({});
		view = await render(<Harness selection={selection} />);
		await focusSeries();
		expect(keys.hasFocusedBook).toBe(false);
		await act(async () => keys.openFocused());
		expect(selection.toggleSeries).toHaveBeenCalledWith("s1");
		expect(selection.toggle).not.toHaveBeenCalled();
	});

	it("turns the book shortcuts off while a series is picked", async () => {
		view = await render(<Harness selection={fakeSelection({ picked: [book] })} />);
		expect(keys.hasTargets).toBe(true);
		view.unmount();
		view = await render(
			<Harness selection={fakeSelection({ picked: [book], pickedSeries: [gifted] })} />,
		);
		expect(keys.hasTargets).toBe(false);
	});
});
