import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, flush, type Rendered, render } from "../../test/render";

const search = vi.hoisted(() => ({ value: {} as { labs?: "1" } }));
const navigate = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	createFileRoute: () => (options: unknown) => ({
		options,
		useSearch: () => search.value,
		useNavigate: () => navigate,
	}),
}));
vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock("@/pages/settings/reader-preview", () => ({ default: () => null }));
vi.mock("@/components/appearance-pickers", () => ({ FontCards: () => null }));
vi.mock("@/components/rsvp-pickers", () => ({
	ModeCards: () => null,
	PAGINATION_STYLE_OPTIONS: [],
}));
vi.mock("@/components/settings/text-spacing-rows", () => ({ TextSpacingRows: () => null }));
vi.mock("@/hooks/use-appearance-settings", () => ({
	PAGE_TURN_REDUCE_MOTION_HINT: "",
	useAppearanceSettings: () =>
		new Proxy({}, { get: (_, key) => (/^(set|adjust)/.test(String(key)) ? () => {} : 1) }),
}));

const { isNewReaderOn } = await import("@/services/reader-labs");
const route = (await import("@/routes/tabs/settings/reader")).Route as unknown as {
	options: { component: React.FC & { preload?: () => Promise<void> } };
};
const ReaderSettings = route.options.component;
// Route files are code-split, so the component is lazy: load it before rendering.
await ReaderSettings.preload?.();

let view: Rendered | undefined;
const labsToggle = (r: Rendered) => r.container.querySelector<HTMLElement>("#labs-new-reader");

beforeEach(() => {
	localStorage.clear();
	search.value = {};
	navigate.mockClear();
	vi.stubEnv("DEV", false);
});
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.unstubAllEnvs();
});

describe("the Labs row in Settings > Reader", () => {
	it("is hidden in a release build until the unlock link opened", async () => {
		view = await render(<ReaderSettings />);
		expect(view.text()).not.toContain("Labs");
		expect(labsToggle(view)).toBeNull();
	});

	it("shows after the unlock link, off, and turns the new reader on for this device", async () => {
		search.value = { labs: "1" };
		view = await render(<ReaderSettings />);
		await flush();
		expect(navigate).toHaveBeenCalledWith({ search: {}, replace: true });
		const toggle = labsToggle(view);
		expect(toggle?.getAttribute("aria-checked")).toBe("false");
		expect(isNewReaderOn()).toBe(false);

		if (toggle) await click(toggle);
		expect(isNewReaderOn()).toBe(true);
		expect(labsToggle(view)?.getAttribute("aria-checked")).toBe("true");
	});
});

describe("Book formatting in Settings > Reader", () => {
	it("shows with the labs reader off", async () => {
		view = await render(<ReaderSettings />);
		expect(isNewReaderOn()).toBe(false);
		expect(view.container.querySelector('[aria-label="Book formatting"]')).not.toBeNull();
	});
});
