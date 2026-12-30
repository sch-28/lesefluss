import { beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ name: "android" }));
const native = vi.hoisted(() => ({ open: vi.fn() }));
const openLink = vi.hoisted(() => vi.fn());
vi.mock("@capacitor/core", () => ({
	Capacitor: { getPlatform: () => platform.name },
	registerPlugin: () => native,
}));
vi.mock("../../../utils/open-link", () => ({ openLink }));

async function translate(text: string) {
	vi.resetModules();
	const { openTranslation } = await import("../open-translation");
	await openTranslation(text);
}

describe("openTranslation (LESE-412.2 ac-3)", () => {
	beforeEach(() => {
		platform.name = "android";
		native.open.mockReset();
		openLink.mockReset();
	});

	it("hands the text to the installed translate app on Android and opens no page", async () => {
		native.open.mockResolvedValue({ opened: true });
		await translate("the dark tower");
		expect(native.open).toHaveBeenCalledWith({ text: "the dark tower" });
		expect(openLink).not.toHaveBeenCalled();
	});

	it("opens the Google Translate page on Android without a translate app", async () => {
		native.open.mockResolvedValue({ opened: false });
		await translate("the dark tower");
		expect(new URL(openLink.mock.calls[0][0]).host).toBe("translate.google.com");
	});

	it("opens the page on a shell built before the plugin", async () => {
		native.open.mockRejectedValue(new Error("not implemented"));
		await translate("tower");
		expect(openLink).toHaveBeenCalledOnce();
	});

	it("opens the page on the web and the desktop, never asking for an app", async () => {
		for (const name of ["web", "electron"]) {
			platform.name = name;
			openLink.mockReset();
			vi.resetModules();
			const { openTranslation } = await import("../open-translation");
			const done = openTranslation("tower");
			expect(openLink, "at once, inside the tap's activation").toHaveBeenCalledOnce();
			await done;
		}
		expect(native.open).not.toHaveBeenCalled();
	});
});
