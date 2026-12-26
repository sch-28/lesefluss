import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../test/render";

const mutations = vi.hoisted(() => ({
	add: { mutateAsync: vi.fn(), isPending: false },
	remove: { mutateAsync: vi.fn(), isPending: false },
	restore: { mutateAsync: vi.fn(), isPending: false },
	rename: { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false },
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("../../services/db/hooks", () => ({
	queryHooks: { useCustomFontMutations: () => mutations },
}));
vi.mock("../toast", () => ({ toast }));
vi.mock("../smart-shelves/shelf-name-dialog", () => ({
	ShelfNameDialog: (p: {
		open: boolean;
		title: string;
		initialName: string;
		fieldLabel: string;
		onSubmit: (name: string) => void;
	}) =>
		p.open ? (
			<div data-testid="name-dialog" data-label={`${p.title}: ${p.fieldLabel}`}>
				{p.initialName}
				<button type="button" onClick={() => p.onSubmit("Lora")}>
					Rename
				</button>
			</div>
		) : null,
}));

const { AddFontButton, RemoveFontButton, RenameFontButton } = await import("../custom-fonts");

const mine = {
	value: "font:abc",
	label: "Mine",
	name: "Mine",
	stack: '"LF Custom abc", sans-serif',
};

let view: Rendered | undefined;
beforeEach(() => {
	for (const m of Object.values(mutations)) m.mutateAsync.mockReset();
	mutations.rename.mutate.mockReset();
	toast.success.mockReset();
	toast.error.mockReset();
});
afterEach(() => {
	view?.unmount();
	view = undefined;
});

async function pickFile(file: File) {
	const input = view?.container.querySelector<HTMLInputElement>("[data-testid=font-add-file]");
	if (!input) throw new Error("no file input");
	Object.defineProperty(input, "files", { value: [file], configurable: true });
	await act(async () => {
		input.dispatchEvent(new Event("change", { bubbles: true }));
	});
}

describe("Add font", () => {
	it("says why a refused file was not added, and reports no pick", async () => {
		mutations.add.mutateAsync.mockResolvedValue({
			ok: false,
			message: "That file is not a TTF, OTF or WOFF2 font.",
		});
		const onAdded = vi.fn();
		view = await render(
			<AddFontButton className="" onAdded={onAdded}>
				Add font
			</AddFontButton>,
		);
		await pickFile(new File(["x"], "notes.txt"));
		expect(toast.error).toHaveBeenCalledWith("That file is not a TTF, OTF or WOFF2 font.");
		expect(onAdded).not.toHaveBeenCalled();
	});

	it("reports the pick once the font is added", async () => {
		mutations.add.mutateAsync.mockResolvedValue({ ok: true, id: "font:abc" });
		const onAdded = vi.fn();
		view = await render(
			<AddFontButton className="" onAdded={onAdded}>
				Add font
			</AddFontButton>,
		);
		await pickFile(new File(["x"], "Mine.ttf"));
		expect(onAdded).toHaveBeenCalledTimes(1);
		expect(toast.error).not.toHaveBeenCalled();
	});
});

describe("Remove font", () => {
	it("removes the font and offers Undo, which puts it back as it was", async () => {
		const removed = { row: { id: "font:abc" }, wasPicked: true };
		mutations.remove.mutateAsync.mockResolvedValue(removed);
		view = await render(<RemoveFontButton font={mine} />);
		await click(view.getButton("Remove Mine"));
		expect(mutations.remove.mutateAsync).toHaveBeenCalledWith("font:abc");
		expect(toast.success).toHaveBeenCalledWith('Removed "Mine"', {
			action: { label: "Undo", onClick: expect.any(Function) },
		});
		await act(async () => toast.success.mock.calls[0][1].action.onClick());
		expect(mutations.restore.mutateAsync).toHaveBeenCalledWith(removed);
	});

	it("says so when the removal fails", async () => {
		mutations.remove.mutateAsync.mockRejectedValue(new Error("db"));
		view = await render(<RemoveFontButton font={mine} />);
		await click(view.getButton("Remove Mine"));
		expect(toast.error).toHaveBeenCalledWith("The font could not be removed.");
		expect(toast.success).not.toHaveBeenCalled();
	});
});

describe("Rename font (LESE-416.3)", () => {
	it("opens the name dialog with the current name and saves the new one", async () => {
		view = await render(<RenameFontButton font={mine} />);
		expect(view.container.querySelector("[data-testid=name-dialog]")).toBeNull();
		await click(view.getButton("Rename Mine"));
		const dialog = view.container.querySelector("[data-testid=name-dialog]");
		expect(dialog?.getAttribute("data-label")).toBe("Rename font: Font name");
		expect(dialog?.textContent).toContain("Mine");
		await click(view.getButton("Rename"));
		expect(mutations.rename.mutate).toHaveBeenCalledWith(
			{ id: "font:abc", name: "Lora" },
			{ onError: expect.any(Function) },
		);
		mutations.rename.mutate.mock.calls[0][1].onError();
		expect(toast.error).toHaveBeenCalledWith("The font could not be renamed.");
	});
});
