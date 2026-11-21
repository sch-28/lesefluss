import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../../test/render";

const toast = vi.hoisted(() => ({ success: vi.fn(), info: vi.fn() }));
vi.mock("@/components/toast", () => ({ toast }));

const { AppVersionLine, LABS_UNLOCK_TAPS } = await import("../app-version");
const { isLabsUnlocked } = await import("@/services/reader-labs");

let view: Rendered | undefined;
let now = 1_000_000;

beforeEach(() => {
	localStorage.clear();
	vi.stubEnv("DEV", false);
	vi.spyOn(Date, "now").mockImplementation(() => now);
});

afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	toast.success.mockClear();
	toast.info.mockClear();
});

async function tap(times: number, gapMs = 200) {
	const line = view?.container.querySelector<HTMLElement>("[data-testid=app-version]");
	if (!line) throw new Error("no version line");
	for (let i = 0; i < times; i++) {
		now += gapMs;
		await click(line);
	}
}

describe("the app version line", () => {
	it("unlocks Labs on the seventh quick tap, with a toast", async () => {
		view = await render(<AppVersionLine />);
		await tap(LABS_UNLOCK_TAPS - 1);
		expect(isLabsUnlocked()).toBe(false);
		expect(toast.success).not.toHaveBeenCalled();

		await tap(1);
		expect(isLabsUnlocked()).toBe(true);
		expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("Labs unlocked"));
		expect(localStorage.getItem("lesefluss:labs-new-reader")).toBeNull();
	});

	it("starts counting again after a pause", async () => {
		view = await render(<AppVersionLine />);
		await tap(4);
		await tap(3, 5000);
		expect(isLabsUnlocked()).toBe(false);
		await tap(LABS_UNLOCK_TAPS - 1);
		expect(isLabsUnlocked()).toBe(true);
	});

	it("says Labs is already unlocked instead of unlocking twice", async () => {
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		view = await render(<AppVersionLine />);
		await tap(LABS_UNLOCK_TAPS);
		expect(toast.success).not.toHaveBeenCalled();
		expect(toast.info).toHaveBeenCalledOnce();
	});
});
