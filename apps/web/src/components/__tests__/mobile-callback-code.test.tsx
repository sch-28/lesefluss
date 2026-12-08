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
});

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
		expect(panel()?.querySelector("h2")?.textContent).toBe(
			"App didn't open? Paste this code in the app",
		);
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
