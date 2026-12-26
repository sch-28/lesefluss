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
	importing: { status: "idle" } as DictionaryImportState,
}));
vi.mock("@/services/db/hooks", () => ({
	queryHooks: {
		useDictionaries: () => ({ data: state.dictionaries }),
		useDictionaryImport: () => state.importing,
	},
}));
const addDictionary = vi.hoisted(() => vi.fn());
vi.mock("@/services/dictionaries", () => ({ addDictionary }));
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
		expect(page.container.querySelector('[data-testid="dictionaries-empty"]')).toBeNull();
	});

	it("says when there is none yet", async () => {
		state.dictionaries = [];
		const page = await renderPage();
		expect(page.text()).toContain("No dictionaries yet.");
	});

	it("lists a dictionary with its name, language, word count and size", async () => {
		state.dictionaries = [ROW];
		const page = await renderPage();
		const row = page.container.querySelector('[data-testid="dictionary-row"]');
		expect(row?.textContent).toContain("Deutsch–English");
		expect(row?.textContent).toMatch(/German · 123k words · 12 MB/);
	});

	it("shows the import with its phase, percent and a Cancel that stops it", async () => {
		state.dictionaries = [];
		const cancel = vi.fn();
		state.importing = {
			status: "running",
			label: "obst.zip",
			progress: { phase: "words", fraction: 0.42 },
			cancel,
		} as DictionaryImportState;
		const page = await renderPage();
		expect(page.text()).toContain("obst.zip");
		expect(page.text()).toContain("Adding words… 42%");
		expect(page.text()).not.toContain("No dictionaries yet.");
		expect(page.getButton("Add dictionary").disabled).toBe(true);
		await click(page.getButton("Cancel"));
		expect(cancel).toHaveBeenCalledOnce();
	});

	it("names a refusal in a toast, and says nothing on cancel", async () => {
		state.dictionaries = [];
		const page = await renderPage();
		addDictionary.mockResolvedValueOnce({ ok: false, cancelled: false, message: "Too large." });
		await pick(page, [new File(["x"], "d.zip")]);
		expect(toast.error).toHaveBeenCalledWith("Too large.");

		addDictionary.mockResolvedValueOnce({ ok: false, cancelled: true });
		await pick(page, [new File(["x"], "d.zip")]);
		expect(toast.error).toHaveBeenCalledOnce();
		expect(toast.success).not.toHaveBeenCalled();

		addDictionary.mockResolvedValueOnce({ ok: true, name: "Obst" });
		await pick(page, [new File(["x"], "d.zip")]);
		expect(toast.success).toHaveBeenCalledWith('Added "Obst"');
	});
});
