import { afterEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../../test/render";
import Onboarding from "..";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ navigate }) }));
vi.mock("../../../hooks/use-auto-save-settings", () => ({
	useAutoSaveSettings: () => ({
		settings: { defaultReaderMode: "page", einkMode: false },
		updateSetting: vi.fn(),
		flush: vi.fn(),
	}),
}));
vi.mock("../../../services/deep-links/use-deep-links", () => ({ replayPendingLink: vi.fn() }));
vi.mock("../../../services/social/buddy-reads", () => ({ buddyReadExists: vi.fn() }));
vi.mock("@/services/db/hooks", () => ({ queryHooks: { useBooks: () => ({ data: undefined }) } }));
const kind = vi.hoisted(() => vi.fn<() => "safari" | "other" | null>(() => "safari"));
vi.mock("@/utils/platform", async (importOriginal) => ({
	...(await importOriginal<object>()),
	installGuideKind: kind,
}));
vi.mock("../steps/welcome", () => ({ default: () => <p>Welcome step</p> }));
vi.mock("../steps/theme", () => ({ default: () => <p>Theme step</p> }));
vi.mock("../steps/speed", () => ({ default: () => <p>Speed step</p> }));
vi.mock("../steps/reader-mode", () => ({ default: () => <p>Reader mode step</p> }));
vi.mock("../steps/pagination-style", () => ({ default: () => <p>Pagination step</p> }));
vi.mock("../steps/books", () => ({ default: () => <p>Books step</p> }));
vi.mock("../steps/sync", () => ({ default: () => <p>Sync step</p> }));

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	localStorage.clear();
	kind.mockReturnValue("safari");
	navigate.mockClear();
});

describe("onboarding in an iPhone Safari tab", () => {
	it("asks for the Home Screen right after Welcome, before any step that imports books", async () => {
		view = await render(<Onboarding />);
		await click(view.getButton("Continue"));
		expect(view.text()).toContain("Add Lesefluss to your Home Screen");
		await click(view.getButton("Continue in Safari anyway"));
		expect(view.text()).toContain("Theme step");
	});

	it("leaves the step out elsewhere and once dismissed", async () => {
		kind.mockReturnValue(null);
		view = await render(<Onboarding />);
		await click(view.getButton("Continue"));
		expect(view.text()).toContain("Theme step");
		view.unmount();

		kind.mockReturnValue("safari");
		localStorage.setItem("lesefluss:install-guide-dismissed", "1");
		view = await render(<Onboarding />);
		await click(view.getButton("Continue"));
		expect(view.text()).toContain("Theme step");
	});

	it("sends Skip setup on Welcome to the guide instead of the library", async () => {
		view = await render(<Onboarding />);
		await click(view.getButton("Skip setup"));
		expect(navigate).toHaveBeenCalledWith({ to: "/install", replace: true });
	});

	it("skips to the library once the guide was dismissed", async () => {
		view = await render(<Onboarding />);
		await click(view.getButton("Continue"));
		await click(view.getButton("Continue in Safari anyway"));
		await click(view.getButton("Skip setup"));
		expect(navigate).toHaveBeenCalledWith({ to: "/tabs/library", replace: true });
	});
});
