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

const prepareGlossaryImage = vi.hoisted(() =>
	vi.fn(
		async (_file: Blob): Promise<{ ok: true; image: string } | { ok: false; reason: string }> => ({
			ok: false,
			reason: "unset",
		}),
	),
);
vi.mock("../../../services/covers/collection-cover-image", async (importOriginal) => ({
	...(await importOriginal<object>()),
	prepareGlossaryImage,
}));

const toastSuccess = vi.hoisted(() =>
	vi.fn((_msg: string, _opts?: { action?: { label: string; onClick: () => void } }) => {}),
);
vi.mock("../../../components/toast", () => ({ toast: { success: toastSuccess } }));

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

describe("GlossaryEntryModal picture", () => {
	const PICTURE = "data:image/webp;base64,UElDVA==";

	async function pickFile() {
		const input = view?.container.querySelector<HTMLInputElement>(
			'[data-testid="glossary-image-file"]',
		);
		if (!input) throw new Error("No picture file input");
		const file = new File(["x"], "face.png", { type: "image/png" });
		Object.defineProperty(input, "files", { value: [file], configurable: true });
		await act(async () => {
			input.dispatchEvent(new Event("change", { bubbles: true }));
		});
	}

	const button = (name: string) =>
		[...(view?.container.querySelectorAll("button") ?? [])].find(
			(b) => b.textContent?.trim() === name,
		);

	it("saves a picked picture, and the avatar shows it", async () => {
		prepareGlossaryImage.mockResolvedValueOnce({ ok: true, image: PICTURE });
		const onSave = vi.fn();
		view = await render(modal(mother, onSave));
		await pickFile();
		expect(onSave).toHaveBeenCalledWith("g1", { image: PICTURE });

		await view.rerender(modal({ ...mother, image: PICTURE }, onSave));
		expect(view.container.querySelector(`img[src="${PICTURE}"]`)).not.toBeNull();
	});

	it("removes the picture, and Undo puts it back (M12)", async () => {
		toastSuccess.mockClear();
		const onSave = vi.fn();
		view = await render(modal({ ...mother, image: PICTURE }, onSave));
		await act(async () => button("Remove picture")?.click());
		expect(onSave).toHaveBeenCalledWith("g1", { image: null });
		const action = toastSuccess.mock.calls[0]?.[1]?.action;
		expect(action?.label).toBe("Undo");
		action?.onClick();
		expect(onSave).toHaveBeenLastCalledWith("g1", { image: PICTURE });
	});

	it("hides the colour swatches while a picture covers the colour (L-51)", async () => {
		view = await render(modal({ ...mother, image: PICTURE }, vi.fn()));
		expect(view.container.querySelector('[aria-label="Color red"]')).toBeNull();
		await view.rerender(modal({ ...mother, image: null }, vi.fn()));
		expect(view.container.querySelector('[aria-label^="Color "]')).not.toBeNull();
	});

	it("shows why a file was refused and saves nothing", async () => {
		prepareGlossaryImage.mockResolvedValueOnce({ ok: false, reason: "Not an image." });
		const onSave = vi.fn();
		view = await render(modal(mother, onSave));
		await pickFile();
		expect(view.container.querySelector('[role="alert"]')?.textContent).toContain("Not an image.");
		expect(onSave).not.toHaveBeenCalled();
	});
});
