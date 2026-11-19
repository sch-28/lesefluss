import { afterEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../../test/render";

const router = vi.hoisted(() => ({
	navigate: vi.fn(),
	history: { canGoBack: vi.fn(() => false), back: vi.fn() },
}));
vi.mock("@tanstack/react-router", () => ({
	useRouter: () => router,
	Navigate: ({ to }: { to: string }) => <p data-testid="redirect">{to}</p>,
}));
vi.mock("@/services/db/hooks", () => ({ queryHooks: { useBooks: () => ({ data: undefined }) } }));
const kind = vi.hoisted(() => vi.fn<() => "safari" | "other" | null>(() => "safari"));
vi.mock("@/utils/platform", () => ({ installGuideKind: kind }));

const { default: InstallPage } = await import("..");
const { shouldOfferInstallGuide } = await import("@/components/install-guide/dismissal");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	localStorage.clear();
	kind.mockReturnValue("safari");
	router.history.canGoBack.mockReturnValue(false);
	vi.clearAllMocks();
});

describe("InstallPage", () => {
	it("sends a visitor without a guide back to the launch route", async () => {
		kind.mockReturnValue(null);
		view = await render(<InstallPage />);
		expect(view.container.querySelector("[data-testid=redirect]")?.textContent).toBe("/");
		expect(view.text()).not.toContain("Add Lesefluss to your Home Screen");
	});

	it("at launch: no Back, and I added it dismisses and replaces with the library", async () => {
		view = await render(<InstallPage />);
		expect(view.text()).toContain("Add Lesefluss to your Home Screen");
		expect(view.queryButton("Back")).toBeNull();
		await click(view.getButton("I added it"));
		expect(shouldOfferInstallGuide()).toBe(false);
		expect(router.navigate).toHaveBeenCalledWith({ to: "/tabs/library", replace: true });
		expect(router.history.back).not.toHaveBeenCalled();
	});

	it("from Settings: Back and Continue in Safari anyway return where the visitor came from", async () => {
		router.history.canGoBack.mockReturnValue(true);
		view = await render(<InstallPage />);
		await click(view.getButton("Back"));
		expect(router.history.back).toHaveBeenCalledOnce();
		expect(shouldOfferInstallGuide()).toBe(true);
		await click(view.getButton("Continue in Safari anyway"));
		expect(router.history.back).toHaveBeenCalledTimes(2);
		expect(shouldOfferInstallGuide()).toBe(false);
		expect(router.navigate).not.toHaveBeenCalled();
	});
});
