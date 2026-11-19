import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../test/render";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRouter: () => ({ navigate, latestLocation: { pathname: "/" } }),
}));
const settings = vi.hoisted(() => ({
	isPending: false,
	data: { onboardingCompleted: true, autoOpenLastBook: false },
}));
vi.mock("@/services/db/hooks", () => ({ queryHooks: { useSettings: () => settings } }));
vi.mock("@/services/db/queries", () => ({
	queries: { getLastReadBookId: vi.fn(async () => null) },
}));
vi.mock("@/services/launch-intent", () => ({ launchHasIntent: vi.fn(async () => false) }));
vi.mock("@/utils/platform", () => ({ installGuideKind: () => "safari" }));

const { Route } = await import("@/routes/index");
// The router plugin splits route components into lazy chunks.
const RootRedirect = Route.options.component as React.FC & { preload?: () => Promise<void> };
await RootRedirect.preload?.();

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	localStorage.clear();
	window.history.replaceState(null, "", "/");
	navigate.mockClear();
});

async function launch() {
	view = await render(<RootRedirect />);
	await vi.waitFor(() => expect(navigate).toHaveBeenCalled());
	return navigate.mock.calls[0][0];
}

describe("launch in an iOS browser tab", () => {
	it("opens the guide until it is dismissed", async () => {
		expect(await launch()).toEqual({ to: "/install", replace: true });
		view?.unmount();
		navigate.mockClear();
		localStorage.setItem("lesefluss:install-guide-dismissed", "1");
		expect(await launch()).toEqual({ to: "/tabs/library", replace: true });
	});

	it("the website's ?install=ios brings a dismissed guide back", async () => {
		localStorage.setItem("lesefluss:install-guide-dismissed", "1");
		window.history.replaceState(null, "", "/?install=ios");
		expect(await launch()).toEqual({ to: "/install", replace: true });
	});
});
