import { afterEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../test/render";

const platform = vi.hoisted(() => ({ desktop: true, native: false }));

vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => platform.native, getPlatform: () => "web" },
}));
vi.mock("../../services/serial-scrapers/native-http", () => ({ NativeHttp: {} }));
vi.mock("../../utils/platform", () => ({
	get IS_DESKTOP() {
		return platform.desktop;
	},
}));

const { CloudflareChallenge } = await import("../cloudflare-challenge");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	platform.desktop = true;
});

describe("CloudflareChallenge", () => {
	it("tells a desktop user Cloudflare blocked the site, with a retry", async () => {
		const onResolved = vi.fn();
		view = await render(<CloudflareChallenge provider="royalroad" onResolved={onResolved} />);
		expect(view.container.textContent).toContain("Cloudflare blocked Royal Road on this computer");
		await click(view.getButton("Try again"));
		expect(onResolved).toHaveBeenCalledOnce();
	});

	it("shows nothing in a browser, where the proxy's error says it", async () => {
		platform.desktop = false;
		view = await render(<CloudflareChallenge providers={["royalroad"]} onResolved={vi.fn()} />);
		expect(view.container.textContent).toBe("");
	});
});
