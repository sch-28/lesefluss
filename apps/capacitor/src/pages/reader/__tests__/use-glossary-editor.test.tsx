import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GlossaryEntry } from "../../../services/db/schema";
import { render } from "../../../test/render";

const add = vi.fn((_: GlossaryEntry, opts?: { onSuccess?: () => void }) => opts?.onSuccess?.());
const addAsync = vi.fn(async (_: GlossaryEntry) => {});
const update = vi.fn();
const remove = vi.fn();

vi.mock("../../../services/db/hooks", () => ({
	queryHooks: {
		useAddGlossaryEntry: () => ({ mutate: add, mutateAsync: addAsync }),
		useUpdateGlossaryEntry: () => ({ mutate: update }),
		useDeleteGlossaryEntry: () => ({ mutate: remove }),
	},
}));

const { useGlossaryEditor } = await import("../use-glossary-editor");
type Editor = ReturnType<typeof useGlossaryEditor>;

const kel = { id: "kel", bookId: "b1", label: "Kelsier" } as GlossaryEntry;

async function mount(entries: GlossaryEntry[] = [kel]) {
	const ref: { current: Editor | null } = { current: null };
	function Probe() {
		ref.current = useGlossaryEditor("b1", entries);
		return null;
	}
	await render(<Probe />);
	return () => ref.current as Editor;
}

afterEach(() => vi.clearAllMocks());

describe("glossary editor", () => {
	it("opens the entry whose label matches case-insensitively instead of adding one", async () => {
		const editor = await mount();
		await act(async () => editor().findOrCreate("“kelsier,”"));
		expect(add).not.toHaveBeenCalled();
		expect(editor().entry?.id).toBe("kel");
	});

	it("adds and opens a new entry for an unknown term", async () => {
		const editor = await mount();
		await act(async () => editor().findOrCreate("Vin."));
		expect(add).toHaveBeenCalledWith(
			expect.objectContaining({ bookId: "b1", label: "Vin" }),
			expect.anything(),
		);
		expect(editor().entry?.label).toBe("Vin");
	});

	it("adds a suggested name without opening it, and never twice", async () => {
		const editor = await mount();
		await act(async () => {
			editor().addNamed("Vin");
			editor().addNamed("Vin");
			editor().addNamed("kelsier");
		});
		expect(addAsync).toHaveBeenCalledOnce();
		expect(addAsync.mock.calls[0][0]).toMatchObject({ bookId: "b1", label: "Vin" });
		expect(editor().entry).toBeNull();
	});

	it("lets a suggested name be added again after the write failed", async () => {
		const editor = await mount();
		addAsync.mockRejectedValueOnce(new Error("disk full"));
		await act(async () => editor().addNamed("Vin"));
		await act(async () => editor().addNamed("Vin"));
		expect(addAsync).toHaveBeenCalledTimes(2);
	});

	it("saves an existing entry's edit and deletes it", async () => {
		const editor = await mount();
		await act(async () => editor().open(kel));
		await act(async () => editor().save("kel", { notes: "Survivor" }));
		expect(update).toHaveBeenCalledWith({
			id: "kel",
			data: expect.objectContaining({ notes: "Survivor" }),
		});
		expect(editor().entry?.notes).toBe("Survivor");
		await act(async () => editor().remove("kel"));
		expect(remove).toHaveBeenCalledWith({ id: "kel" });
	});

	it("saves an edit the sheet commits after it closed (Android back)", async () => {
		const editor = await mount();
		await act(async () => editor().open(kel));
		await act(async () => editor().close());
		await act(async () => editor().save("kel", { notes: "Survivor" }));
		expect(update).toHaveBeenCalledWith({
			id: "kel",
			data: expect.objectContaining({ notes: "Survivor" }),
		});
		expect(editor().entry).toBeNull();
	});

	it("adds a draft whose label is committed as the sheet closes", async () => {
		const editor = await mount();
		await act(async () => editor().addDraft());
		const draft = editor().entry as GlossaryEntry;
		await act(async () => editor().close());
		await act(async () => editor().save(draft.id, { label: "Elend" }));
		expect(add).toHaveBeenCalledWith(expect.objectContaining({ id: draft.id, label: "Elend" }));
	});

	it("adds a sheet's draft only once it has a label, and drops it when closed without one", async () => {
		const editor = await mount();
		await act(async () => editor().addDraft());
		const draft = editor().entry as GlossaryEntry;
		await act(async () => editor().save(draft.id, { notes: "x" }));
		expect(add).not.toHaveBeenCalled();
		await act(async () => editor().save(draft.id, { label: "Elend" }));
		expect(add).toHaveBeenCalledWith(expect.objectContaining({ id: draft.id, label: "Elend" }));
		await act(async () => editor().addDraft());
		const second = editor().entry as GlossaryEntry;
		await act(async () => editor().remove(second.id));
		expect(remove).not.toHaveBeenCalled();
		await act(async () => editor().close());
		expect(editor().entry).toBeNull();
	});
});
