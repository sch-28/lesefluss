import type { ReactNode } from "react";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { click, render } from "../../../test/render";

vi.mock("../../sheet-or-dialog", () => ({
	SheetOrDialog: (p: { open: boolean; children: ReactNode }) => (p.open ? p.children : null),
}));
vi.mock("../../confirm-dialog", () => ({
	ConfirmDialog: (p: {
		open: boolean;
		title: string;
		confirmLabel: string;
		onConfirm: () => void;
	}) =>
		p.open ? (
			<div data-testid="confirm">
				{p.title}
				<button type="button" onClick={p.onConfirm}>
					{p.confirmLabel}
				</button>
			</div>
		) : null,
}));

const { CustomThemeEditor } = await import("../custom-theme-editor");
const { DEFAULT_CUSTOM_COLORS } = await import("../../../theme/custom-theme");

const initial = { name: "Dusk", mode: "light" as const, colors: DEFAULT_CUSTOM_COLORS.light };

async function type(input: HTMLInputElement, value: string) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

async function mount(onSave = vi.fn()) {
	const view = await render(
		<CustomThemeEditor
			open
			onOpenChange={vi.fn()}
			title="Edit theme"
			initial={initial}
			isNew={false}
			onSave={onSave}
		/>,
	);
	const field = (label: string) => {
		const el = [...view.container.querySelectorAll("label")].find((l) => l.textContent === label);
		return view.container.querySelector<HTMLInputElement>(`#${CSS.escape(el?.htmlFor ?? "")}`);
	};
	const rows = () =>
		[...view.container.querySelectorAll('[data-testid="theme-editor-contrast"] li')].map(
			(li) => li.textContent,
		);
	return { view, field, rows, onSave };
}

describe("CustomThemeEditor", () => {
	it("updates the preview and the ratios as a colour changes", async () => {
		const { view, field, rows } = await mount();
		expect(rows()[0]).not.toContain("hard to see");
		await type(field("Text") as HTMLInputElement, "#c8c8c8");
		expect(rows()[0]).toMatch(/^Text1\.\d : 1hard to see$/);
		const preview = view.container.querySelector<HTMLElement>(
			'[data-testid="theme-editor-preview"]',
		);
		expect(preview?.style.getPropertyValue("--foreground")).toBe("#c8c8c8");
	});

	it("saves a readable theme at once", async () => {
		const { view, onSave } = await mount();
		await click(view.getButton("Save theme"));
		expect(onSave).toHaveBeenCalledWith(initial);
	});

	it("asks before saving text below 3:1, and still saves", async () => {
		const { view, field, onSave } = await mount();
		await type(field("Text") as HTMLInputElement, "#e0e0e0");
		await click(view.getButton("Save theme"));
		expect(onSave).not.toHaveBeenCalled();
		expect(view.text()).toContain("This theme is hard to read");
		await click(view.getButton("Save anyway"));
		expect(onSave).toHaveBeenCalledWith({
			...initial,
			colors: { ...initial.colors, foreground: "#e0e0e0" },
		});
	});

	it("keeps a half-typed hex out of the theme", async () => {
		const { view, field, onSave } = await mount();
		await type(field("Accent") as HTMLInputElement, "#12");
		await click(view.getButton("Save theme"));
		expect(onSave).toHaveBeenCalledWith(initial);
	});
});
