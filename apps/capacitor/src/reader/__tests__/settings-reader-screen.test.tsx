import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../test/render";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	createFileRoute: () => (options: unknown) => ({
		options,
		useSearch: () => ({}),
		useNavigate: () => vi.fn(),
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

const brightness = vi.hoisted(() => ({ props: null as { livePreview?: boolean } | null }));
vi.mock("@/services/reader-window", async (importActual) => ({
	...(await importActual<object>()),
	IS_READER_WINDOW_SUPPORTED: true,
}));
vi.mock("@/pages/reader/brightness-control", () => ({
	BrightnessControl: (props: { livePreview?: boolean }) => {
		brightness.props = props;
		return <div data-testid="brightness-control" />;
	},
}));

const route = (await import("@/routes/tabs/settings/reader")).Route as unknown as {
	options: { component: React.FC & { preload?: () => Promise<void> } };
};
const ReaderSettings = route.options.component;
await ReaderSettings.preload?.();

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	brightness.props = null;
});

describe("Settings > Reader > Screen in the Android app (LESE-287)", () => {
	it("offers the reading brightness without changing the screen from Settings", async () => {
		view = await render(<ReaderSettings />);
		expect(view.text()).toContain("Brightness while reading");
		expect(view.container.querySelector("[data-testid=brightness-control]")).not.toBeNull();
		expect(brightness.props?.livePreview).toBe(false);
	});
});
