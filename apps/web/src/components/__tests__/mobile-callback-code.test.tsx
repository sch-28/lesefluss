import type React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/mobile-deep-link", () => ({
	MOBILE_FLOW_COOKIE: "flow",
	MobileSearchSchema: { parse: (data: unknown) => data },
	mobileDeepLinkFor: vi.fn(),
	mobileFlowMark: () => "mark",
}));

const { Route } = await import("~/routes/auth/mobile-callback");
const { APP_OPEN_GRACE_MS } = await import("../handover-code");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CODE = `${"a".repeat(43)}.s1`;

let root: Root | undefined;
afterEach(() => {
	act(() => root?.unmount());
	root = undefined;
	document.body.innerHTML = "";
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

async function openConfirm() {
	vi.spyOn(Route, "useLoaderData").mockReturnValue({ kind: "confirm", email: "m@x.test" } as never);
	vi.spyOn(Route, "useSearch").mockReturnValue({ state: "s1" } as never);
	const Page = Route.options.component as () => React.ReactElement;
	const container = document.body.appendChild(document.createElement("div"));
	await act(async () => {
		root = createRoot(container);
		root.render(<Page />);
	});
}

async function openPage(app: string | undefined) {
	vi.useFakeTimers();
	vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, href: "" } as Location);
	vi.spyOn(Route, "useLoaderData").mockReturnValue({
		kind: "ok",
		deepLink: "lesefluss://auth-callback?code=x&state=s1",
		handoverCode: CODE,
	} as never);
	vi.spyOn(Route, "useSearch").mockReturnValue(
		(app ? { state: "s1", app } : { state: "s1" }) as never,
	);
	const Page = Route.options.component as () => React.ReactElement;
	const container = document.body.appendChild(document.createElement("div"));
	await act(async () => {
		root = createRoot(container);
		root.render(<Page />);
	});
}

const panel = () => document.querySelector("[data-testid=handover-code]:not([aria-hidden=true])");
const reserved = () => document.querySelector("[data-testid=handover-code][aria-hidden=true]");

describe("the code on the hand-over page (LESE-399)", () => {
	it("shows the desktop app's code at once, since no App Link says whether the app opened", async () => {
		await openPage("desktop");
		expect(panel()?.querySelector("code")?.textContent).toBe(CODE);
		expect(panel()?.querySelector("h2")?.textContent).toBe("Or paste this code in the app");
		expect(document.body.textContent).toContain("click the button below");
		expect(document.body.textContent).not.toContain("tap the button");
	});

	it("shows a phone's code only once the page stayed in front", async () => {
		await openPage(undefined);
		expect(panel()).toBeNull();
		expect(reserved()?.classList.contains("invisible")).toBe(true);
		await act(async () => vi.advanceTimersByTime(APP_OPEN_GRACE_MS));
		expect(panel()?.querySelector("h2")?.textContent).toBe(
			"Still here? Paste this code in the app",
		);
	});
});

describe("the confirm step on the hand-over page (LESE-406)", () => {
	it("holds the code block's place before Continue, the length of the code it will bring", async () => {
		await openConfirm();
		const held = reserved()?.querySelector("code")?.textContent ?? "";
		expect(held.length).toBe(CODE.length);
		expect(panel()).toBeNull();
	});

	it("says a failed Continue over the held place, so the button stays where it was pressed (LESE-406)", async () => {
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
		await openConfirm();
		const button = [...document.querySelectorAll("button")].find((b) =>
			b.textContent?.includes("Continue to the app"),
		);
		await act(async () => button?.click());
		await vi.waitFor(() =>
			expect(document.body.textContent).toContain(
				"Start the sign-in again from the Lesefluss app.",
			),
		);
		expect(reserved()).not.toBeNull();
	});

	it("keeps Continue one width while it signs in", async () => {
		await openConfirm();
		const label = document.querySelector("[data-slot=busy-label]");
		expect(label?.textContent).toBe("Continue to the app");
		expect(label?.getAttribute("data-reserve")).toBe("Signing in…");
	});
});
