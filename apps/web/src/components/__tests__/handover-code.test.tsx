import type React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_OPEN_GRACE_MS, HandoverCode } from "../handover-code";

const { Route: AppCallbackRoute } = await import("~/routes/auth/app-callback");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CODE = `${"a".repeat(43)}.0b7e4d1c-2f9a-4e8b-9c3d-5a6f7e8d9c0b`;

let root: Root | undefined;
let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
	visibility = "visible";
	vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});
afterEach(() => {
	act(() => root?.unmount());
	root = undefined;
	document.body.innerHTML = "";
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

async function mount(node: React.ReactElement) {
	const container = document.body.appendChild(document.createElement("div"));
	await act(async () => {
		root = createRoot(container);
		root.render(node);
	});
}

const panel = () => document.querySelector("[data-testid=handover-code]:not([aria-hidden=true])");
const reserved = () => document.querySelector("[data-testid=handover-code][aria-hidden=true]");
const button = (name: string) =>
	[...document.querySelectorAll("button")].find((b) => b.textContent === name);

describe("the hand-over code (LESE-399)", () => {
	it("shows the code with Copy and where it goes in the app", async () => {
		await mount(<HandoverCode code={CODE} isPhone={false} />);
		expect(panel()?.querySelector("h2")?.textContent).toBe(
			"App didn't open? Paste this code in the app",
		);
		expect(panel()?.querySelector("code")?.textContent).toBe(CODE);
		expect(panel()?.textContent).toContain("Settings › Cloud sync › Enter code from your browser");
		expect(panel()?.textContent).toContain("Works once, for 5 minutes");
		expect(button("Copy")).toBeTruthy();
	});

	it("copies the code and says so for two seconds", async () => {
		vi.useFakeTimers();
		const writeText = vi.fn(async () => {});
		vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
		await mount(<HandoverCode code={CODE} isPhone />);
		await act(async () => button("Copy")?.click());
		expect(writeText).toHaveBeenCalledWith(CODE);
		expect(button("Copied")).toBeTruthy();
		await act(async () => vi.advanceTimersByTime(2000));
		expect(button("Copy")).toBeTruthy();
	});

	it("selects the code when the clipboard refuses", async () => {
		vi.stubGlobal("navigator", {
			...navigator,
			clipboard: { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) },
		});
		await mount(<HandoverCode code={CODE} isPhone />);
		await act(async () => button("Copy")?.click());
		expect(window.getSelection()?.toString()).toBe(CODE);
		expect(button("Copied")).toBeUndefined();
	});
});

describe("the Android App Link page (LESE-399)", () => {
	async function openAppCallback() {
		vi.useFakeTimers();
		vi.stubGlobal("navigator", { ...navigator, userAgent: "Mozilla/5.0 (Linux; Android 15)" });
		const [code, state] = CODE.split(".");
		window.history.replaceState(null, "", `/auth/app-callback#code=${code}&state=${state}`);
		const Page = AppCallbackRoute.options.component as () => React.ReactElement;
		await mount(<Page />);
	}

	it("shows the code only once the app has not taken the link for two seconds", async () => {
		await openAppCallback();
		expect(window.location.hash).toBe("");
		expect(panel()).toBeNull();
		// Held in place while hidden, so the reveal does not move the Open Lesefluss button.
		expect(reserved()?.classList.contains("invisible")).toBe(true);
		await act(async () => vi.advanceTimersByTime(APP_OPEN_GRACE_MS - 1));
		expect(panel()).toBeNull();
		await act(async () => vi.advanceTimersByTime(1));
		expect(panel()?.querySelector("h2")?.textContent).toBe(
			"Still here? Paste this code in the app",
		);
		expect(panel()?.querySelector("code")?.textContent).toBe(CODE);
	});

	it("paints nothing until the Android branch is known, so the centred column does not jump", async () => {
		const Page = AppCallbackRoute.options.component as () => React.ReactElement;
		const html = renderToString(<Page />);
		expect(html).toMatch(/class="invisible[^"]*"[^>]*data-testid="app-callback-card"/);
		await openAppCallback();
		expect(
			document.querySelector("[data-testid=app-callback-card]")?.classList.contains("invisible"),
		).toBe(false);
	});

	it("keeps the code hidden while the app is in front, and shows it when the user comes back", async () => {
		await openAppCallback();
		visibility = "hidden";
		document.dispatchEvent(new Event("visibilitychange"));
		await act(async () => vi.advanceTimersByTime(APP_OPEN_GRACE_MS * 3));
		expect(panel()).toBeNull();
		visibility = "visible";
		await act(async () => document.dispatchEvent(new Event("visibilitychange")));
		expect(panel()).not.toBeNull();
	});
});
