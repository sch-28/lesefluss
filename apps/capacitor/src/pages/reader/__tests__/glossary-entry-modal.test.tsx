import type React from "react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GlossaryEntry } from "../../../services/db/schema";
import { type Rendered, render } from "../../../test/render";

vi.mock("@lesefluss/ui/drawer", () => {
	const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return {
		Drawer: ({ open, children }: { open: boolean; children?: React.ReactNode }) =>
			open ? <div>{children}</div> : null,
		DrawerContent: Pass,
		DrawerDescription: Pass,
		DrawerHeader: Pass,
		DrawerTitle: Pass,
	};
});

const { default: GlossaryEntryModal } = await import("../glossary-entry-modal");

const mother = {
	id: "g1",
	bookId: "b1",
	label: "mother",
	notes: null,
	color: "#47d188",
	hideMarker: false,
} as GlossaryEntry;

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

function modal(
	entry: GlossaryEntry | null,
	onSave: () => void,
	currentBookId: string | null = "b1",
) {
	return (
		<GlossaryEntryModal
			entry={entry}
			currentBookId={currentBookId}
			firstMentionContext={null}
			onClose={() => {}}
			onSave={onSave}
			onDelete={() => {}}
			onJumpFirst={() => {}}
			onJumpNext={() => {}}
		/>
	);
}

async function typeNotes(text: string) {
	const area = view?.container.querySelector("textarea") as HTMLTextAreaElement;
	await act(async () => {
		area.focus();
		Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, text);
		area.dispatchEvent(new Event("input", { bubbles: true }));
	});
	return area;
}

describe("GlossaryEntryModal notes", () => {
	it("saves typed notes when the sheet closes without a blur (Android back)", async () => {
		const onSave = vi.fn();
		view = await render(modal(mother, onSave));
		await typeNotes("Ragnar's mother");
		await view.rerender(modal(null, onSave));
		expect(onSave).toHaveBeenCalledWith("g1", { notes: "Ragnar's mother" });
	});

	it("saves typed notes once when the blur already saved them", async () => {
		const onSave = vi.fn();
		view = await render(modal(mother, onSave));
		const area = await typeNotes("Ragnar's mother");
		await act(async () => area.blur());
		await view.rerender(modal(null, onSave));
		expect(onSave).toHaveBeenCalledTimes(1);
	});

	it("does not save typed notes into an entry it deletes", async () => {
		const onSave = vi.fn();
		view = await render(modal(mother, onSave));
		await typeNotes("Ragnar's mother");
		const remove = view.container.querySelector(
			'button[aria-label="Delete entry"]',
		) as HTMLButtonElement;
		await act(async () => remove.click());
		await view.rerender(modal(null, onSave));
		expect(onSave).not.toHaveBeenCalled();
	});
});

describe("GlossaryEntryModal label", () => {
	it("saves a draft's typed name when the sheet closes without a blur", async () => {
		const onSave = vi.fn();
		const draft = { ...mother, id: "draft-1", label: "" } as GlossaryEntry;
		view = await render(modal(draft, onSave));
		const input = view.container.querySelector('input[placeholder="Name"]') as HTMLInputElement;
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
				input,
				"Ragnar",
			);
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await view.rerender(modal(null, onSave));
		expect(onSave).toHaveBeenCalledWith("draft-1", { label: "Ragnar" });
	});
});

describe("GlossaryEntryModal outside a book (LESE-9.1)", () => {
	it("offers no scope switch and no mention jumps, and still saves notes", async () => {
		const onSave = vi.fn();
		view = await render(modal({ ...mother, bookId: null }, onSave, null));
		expect(view.container.querySelector("[aria-label='Global glossary entry']")).toBeNull();
		const labels = [...view.container.querySelectorAll("button")].map((b) => b.textContent);
		expect(labels).not.toContain("Jump to first mention");
		expect(labels).not.toContain("Jump to next mention");
		const area = await typeNotes("a note");
		await act(async () => area.blur());
		expect(onSave).toHaveBeenCalledWith("g1", { notes: "a note" });
	});
});
