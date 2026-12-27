import type React from "react";
import { act, Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DictionaryRow } from "../../../services/db/schema";
import type { DictionaryImportState } from "../../../services/dictionaries/import-state";
import { click, flush, type Rendered, render } from "../../../test/render";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

const state = vi.hoisted(() => ({
	dictionaries: undefined as DictionaryRow[] | undefined,
	order: "",
	wiktionaryEnabled: true,
	wikipediaEnabled: true,
	importing: { status: "idle" } as DictionaryImportState,
}));
const saveSettings = vi.hoisted(() => vi.fn());
const updateDictionary = vi.hoisted(() => vi.fn());
const removeDictionary = vi.hoisted(() => vi.fn());
const restoreDictionary = vi.hoisted(() => vi.fn());
vi.mock("@/services/db/hooks", async () => {
	const { orderedSources } = await import("../../../services/dictionaries/order");
	return {
		queryHooks: {
			useLookupSources: () =>
				state.dictionaries &&
				orderedSources(state.dictionaries, {
					order: state.order,
					wiktionaryEnabled: state.wiktionaryEnabled,
				}),
			useDictionaryImport: () => state.importing,
			useSaveSettings: () => ({ mutate: saveSettings }),
			useUpdateDictionary: () => ({ mutate: updateDictionary }),
			useRemoveDictionary: () => ({ mutate: removeDictionary }),
			useRestoreDictionary: () => ({ mutate: restoreDictionary }),
			useSettings: () => ({ data: { wikipediaEnabled: state.wikipediaEnabled } }),
		},
	};
});
const addDictionary = vi.hoisted(() => vi.fn());
vi.mock("@/services/dictionaries", () => ({ addDictionary, REMOVE_UNDO_MS: 6000 }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/components/toast", () => ({ toast }));

const { Route } = await import("../../../routes/tabs/settings/dictionaries");
type Page = { options: { component: React.ComponentType & { preload?: () => Promise<void> } } };

const ROW: DictionaryRow = {
	id: "d1",
	name: "Deutsch–English",
	sourceLang: "de",
	sortOrder: 0,
	enabled: true,
	status: "ready",
	wordCount: 123_456,
	bytes: 12 * 1024 * 1024,
	ifoMeta: {},
	files: { dict: "d1.dict.dz", dictzip: true, dictBytes: 1 },
	createdAt: 0,
} as unknown as DictionaryRow;

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	state.dictionaries = undefined;
	state.order = "";
	state.wiktionaryEnabled = true;
	state.wikipediaEnabled = true;
	state.importing = { status: "idle" } as DictionaryImportState;
	vi.clearAllMocks();
});

async function renderPage() {
	const Component = (Route as unknown as Page).options.component;
	await act(async () => {
		await Component.preload?.();
	});
	view = await render(
		<Suspense fallback={null}>
			<Component />
		</Suspense>,
	);
	await flush();
	return view;
}

const rowIds = (page: Rendered) =>
	[...page.container.querySelectorAll<HTMLElement>('[data-testid="dictionary-row"]')].map(
		(r) => r.dataset.source,
	);
const bodyButtonOrNull = (name: string) =>
	([...document.body.querySelectorAll("button, [role='menuitem']")].find(
		(b) => b.textContent?.trim() === name,
	) as HTMLButtonElement | undefined) ?? null;
const bodyButton = (name: string) => {
	const button = bodyButtonOrNull(name);
	if (!button) throw new Error(`No button named ${name}`);
	return button;
};

async function pick(page: Rendered, files: File[]) {
	const input = page.container.querySelector<HTMLInputElement>(
		'[data-testid="dictionary-add-file"]',
	) as HTMLInputElement;
	Object.defineProperty(input, "files", { value: files, configurable: true });
	await act(async () => {
		input.dispatchEvent(new Event("change", { bubbles: true }));
	});
	await flush();
}

describe("Settings > Dictionaries", () => {
	it("reserves the list while it loads", async () => {
		const page = await renderPage();
		expect(page.container.querySelector('[role="status"]')).not.toBeNull();
		expect(page.container.querySelector('[data-testid="dictionaries-empty"]')?.className).toContain(
			"invisible",
		);
	});

	it("holds the place of the two rows every list has (LESE-432.11)", async () => {
		const page = await renderPage();
		const held = page.container.querySelector('[data-testid="reserved-card"]');
		expect(held?.querySelectorAll('[data-testid="dictionary-row"]')).toHaveLength(2);
	});

	it("says when there is none yet", async () => {
		state.dictionaries = [];
		const page = await renderPage();
		expect(
			page.container.querySelector('[data-testid="dictionaries-empty"]')?.textContent,
		).toContain("No offline dictionaries yet.");
		expect(page.text()).toContain(".ifo, .idx and .dict");
	});

	it("lists a dictionary with its name, word count, size and language", async () => {
		state.dictionaries = [ROW];
		const page = await renderPage();
		const row = page.container.querySelector('[data-source="d1"]');
		expect(row?.textContent).toContain("Deutsch–English");
		expect(row?.textContent).toMatch(/123k words · 12 MB/);
		expect(page.getButton("Language of Deutsch–English").textContent).toContain("German");
	});

	it("offers Any language for a dictionary without one (LESE-142.3)", async () => {
		state.dictionaries = [{ ...ROW, sourceLang: null }];
		const page = await renderPage();
		expect(page.getButton("Language of Deutsch–English").textContent).toContain("Any language");
	});

	it("saves the language picked for a dictionary, and Any language as none (LESE-142.3)", async () => {
		state.dictionaries = [ROW];
		const page = await renderPage();
		await click(page.getButton("Language of Deutsch–English"));
		const english = [...document.body.querySelectorAll("button")].find((b) =>
			b.textContent?.startsWith("English"),
		);
		await click(english as HTMLElement);
		expect(updateDictionary).toHaveBeenCalledWith({ id: "d1", patch: { sourceLang: "en" } });
		await click(page.getButton("Language of Deutsch–English"));
		await click(bodyButton("Any language"));
		expect(updateDictionary).toHaveBeenCalledWith({ id: "d1", patch: { sourceLang: null } });
	});

	it("lists Wiktionary in the order, after the imported dictionaries by default (LESE-142.3)", async () => {
		state.dictionaries = [ROW];
		const page = await renderPage();
		expect(rowIds(page)).toEqual(["d1", "wiktionary", "wikipedia"]);
		expect(page.text()).toContain("Wiktionary");
	});

	it("saves the order a Move up gives, Wiktionary included (LESE-142.3)", async () => {
		state.dictionaries = [ROW, { ...ROW, id: "d2", name: "Obst" }];
		const page = await renderPage();
		await click(page.getButton("More for Wiktionary"));
		await click(bodyButton("Move up"));
		expect(saveSettings).toHaveBeenCalledWith(
			{ dictionaryOrder: "d1 wiktionary d2" },
			expect.anything(),
		);
		expect(rowIds(page)).toEqual(["d1", "wiktionary", "d2", "wikipedia"]);
	});

	it("shows no empty menu for Wiktionary alone (LESE-142.3)", async () => {
		state.dictionaries = [];
		const page = await renderPage();
		expect(page.queryButton("More for Wiktionary")).toBeNull();
		expect(page.queryButton("Use Wiktionary")).not.toBeNull();
	});

	it("offers no Move up on the first row and no Move down on the last", async () => {
		state.dictionaries = [ROW];
		const page = await renderPage();
		await click(page.getButton("More for Deutsch–English"));
		expect(bodyButton("Move up").disabled).toBe(true);
		expect(bodyButton("Move down").disabled).toBe(false);
	});

	it("turns a dictionary and Wiktionary off with their switches (LESE-142.3)", async () => {
		state.dictionaries = [ROW];
		const page = await renderPage();
		await click(page.getButton("Use Deutsch–English"));
		expect(updateDictionary).toHaveBeenCalledWith({ id: "d1", patch: { enabled: false } });
		await click(page.getButton("Use Wiktionary"));
		expect(saveSettings).toHaveBeenCalledWith({ wiktionaryEnabled: false });
	});

	it("keeps Wikipedia last with its own switch, and no menu (LESE-416.2)", async () => {
		state.dictionaries = [ROW];
		const page = await renderPage();
		expect(rowIds(page).at(-1)).toBe("wikipedia");
		expect(page.queryButton("More for Wikipedia")).toBeNull();
		await click(page.getButton("Use Wikipedia"));
		expect(saveSettings).toHaveBeenCalledWith({ wikipediaEnabled: false });
	});

	it("removes a dictionary at once with an Undo, and offers no Remove for Wiktionary (LESE-416.2)", async () => {
		state.dictionaries = [ROW];
		const page = await renderPage();
		await click(page.getButton("More for Wiktionary"));
		expect(bodyButtonOrNull("Remove")).toBeNull();
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		await flush();

		await click(page.getButton("More for Deutsch–English"));
		await click(bodyButton("Remove"));
		expect(removeDictionary).toHaveBeenCalledWith("d1", expect.anything());
		expect(document.querySelector('[role="alertdialog"]')).toBeNull();
		const onSuccess = removeDictionary.mock.calls[0][1].onSuccess as () => void;
		onSuccess();
		const [message, options] = toast.success.mock.calls[0];
		expect(message).toBe('Removed "Deutsch–English"');
		expect(options).toMatchObject({ duration: 6000, action: { label: "Undo" } });
		options.action.onClick();
		expect(restoreDictionary).toHaveBeenCalledWith("d1", expect.anything());
	});

	it("shows the import with its phase, percent and a Cancel that stops it", async () => {
		state.dictionaries = [];
		const cancel = vi.fn();
		state.importing = {
			status: "running",
			label: "obst.zip",
			progress: { phase: "words", fraction: 0.42 },
			cancelling: false,
			cancel,
		} as DictionaryImportState;
		const page = await renderPage();
		expect(page.text()).toContain("obst.zip");
		expect(page.text()).toContain("Adding words… 42%");
		expect(page.container.querySelector('[data-testid="dictionaries-empty"]')).toBeNull();
		expect(page.getButton("Add dictionary").disabled).toBe(true);
		await click(page.getButton("Cancel"));
		expect(cancel).toHaveBeenCalledOnce();
	});

	it("says Cancelling once Cancel was pressed, and takes no second press (LESE-412.5)", async () => {
		state.dictionaries = [];
		state.importing = {
			status: "running",
			label: "obst.tar",
			progress: { phase: "copying", fraction: 0.3 },
			cancelling: true,
			cancel: vi.fn(),
		} as DictionaryImportState;
		const page = await renderPage();
		expect(page.text()).toContain("Cancelling…");
		expect(page.text()).not.toContain("Copying… 30%");
		expect(page.getButton("Cancel").disabled).toBe(true);
	});

	it("names a refusal in a toast, and says nothing on cancel", async () => {
		state.dictionaries = [];
		const page = await renderPage();
		addDictionary.mockResolvedValueOnce({ ok: false, cancelled: false, message: "Too large." });
		await pick(page, [new File(["x"], "d.zip")]);
		expect(toast.error).toHaveBeenCalledWith("Too large.", { id: "dictionary-add" });

		addDictionary.mockResolvedValueOnce({ ok: false, cancelled: true });
		await pick(page, [new File(["x"], "d.zip")]);
		expect(toast.error).toHaveBeenCalledOnce();
		expect(toast.success).not.toHaveBeenCalled();

		addDictionary.mockResolvedValueOnce({ ok: true, name: "Obst" });
		await pick(page, [new File(["x"], "d.zip")]);
		expect(toast.success).toHaveBeenCalledWith('Added "Obst"', { id: "dictionary-add" });
	});
});
