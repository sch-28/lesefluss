import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
	customThemes: [] as unknown[],
	themeDark: "polar-night",
	setTheme: vi.fn(),
	add: vi.fn(async () => {}),
	setDeleted: vi.fn(async () => {}),
	saveSettings: vi.fn(),
	toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
vi.mock("../../../contexts/theme-context", () => ({
	useTheme: () => ({
		customThemes: state.customThemes,
		themeLight: "ivory",
		themeDark: state.themeDark,
		setTheme: state.setTheme,
	}),
}));
vi.mock("../../../services/db/hooks", () => ({
	queryHooks: {
		useCustomThemeMutations: () => ({
			add: { mutateAsync: state.add },
			update: { mutateAsync: vi.fn() },
			setDeleted: { mutateAsync: state.setDeleted },
		}),
		useSaveSettings: () => ({ mutate: state.saveSettings }),
	},
}));
vi.mock("../../../services/export", () => ({ exportTextFile: vi.fn() }));
vi.mock("../../toast", () => ({ toast: state.toast }));

const { useCustomThemeActions, IMPORT_ERROR_MESSAGES } = await import("../custom-themes");

const dusk = {
	id: "custom:dusk",
	name: "Dusk",
	mode: "dark" as const,
	colors: { background: "#101418", foreground: "#e6e1d8", surface: "#1a2026", accent: "#7fb0d8" },
};
const themeFile = (patch: Record<string, unknown> = {}) =>
	JSON.stringify({ format: "lesefluss-theme", version: 1, ...dusk, id: undefined, ...patch });

let actions: ReturnType<typeof useCustomThemeActions>;
function Probe() {
	actions = useCustomThemeActions();
	return null;
}

beforeEach(async () => {
	vi.clearAllMocks();
	state.customThemes = [];
	state.themeDark = "polar-night";
	await render(<Probe />);
});

const importText = (text: string) =>
	act(() => actions.importFile(new File([text], "t.lesefluss-theme.json")));

describe("importing a theme file", () => {
	it("adds a valid theme under a free name without applying it", async () => {
		state.customThemes = [dusk];
		await render(<Probe />);
		await importText(themeFile());
		expect(state.add).toHaveBeenCalledWith(
			expect.objectContaining({ name: "Dusk (2)", mode: "dark", colors: dusk.colors }),
		);
		expect(state.setTheme).not.toHaveBeenCalled();
		expect(state.toast.success).toHaveBeenCalledWith('Imported "Dusk (2)"');
	});

	it("warns when the imported text is hard to read", async () => {
		await importText(themeFile({ colors: { ...dusk.colors, foreground: "#202428" } }));
		expect(state.add).toHaveBeenCalled();
		expect(state.toast.warning).toHaveBeenCalledWith(expect.stringContaining("hard to read"));
	});

	it.each([
		["too-large", "x".repeat(5000)],
		["not-json", "not json"],
		["not-a-theme", JSON.stringify({ hello: 1 })],
		["invalid", themeFile({ colors: { ...dusk.colors, accent: "red" } })],
		["invalid", themeFile({ extra: 1 })],
	] as const)("refuses %s and changes nothing", async (error, text) => {
		await importText(text);
		expect(state.add).not.toHaveBeenCalled();
		expect(state.toast.error).toHaveBeenCalledWith(IMPORT_ERROR_MESSAGES[error]);
	});
});

describe("deleting a theme", () => {
	it("falls back to the side's default when it was in use, and undo restores both", async () => {
		state.customThemes = [dusk];
		state.themeDark = dusk.id;
		await render(<Probe />);
		await act(() => actions.remove(dusk));
		expect(state.setDeleted).toHaveBeenCalledWith({ id: dusk.id, deleted: true });
		expect(state.setTheme).toHaveBeenCalledWith("dark");
		const undo = state.toast.success.mock.calls[0][1].action.onClick;
		await act(async () => undo());
		expect(state.setDeleted).toHaveBeenLastCalledWith({ id: dusk.id, deleted: false });
		expect(state.saveSettings).toHaveBeenCalledWith({ themeDark: dusk.id });
	});

	it("leaves the theme in use alone when another was deleted", async () => {
		state.customThemes = [dusk];
		await render(<Probe />);
		await act(() => actions.remove(dusk));
		expect(state.setTheme).not.toHaveBeenCalled();
	});
});
