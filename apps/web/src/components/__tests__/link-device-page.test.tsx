import type React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/session-context", () => ({
	useAuthSession: () => ({ user: { email: "fay@example.test" } }),
}));
vi.mock("~/lib/device-link", () => ({
	describeDeviceLink: vi.fn(async () => ({ state: "invalid" })),
	decideDeviceLink: vi.fn(async () => "invalid"),
}));

const { Route } = await import("~/routes/link/index");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
	act(() => root?.unmount());
	root = undefined;
	document.body.innerHTML = "";
});

const buttonNamed = (name: string) =>
	[...document.querySelectorAll("button")].find((b) => b.textContent === name) as HTMLButtonElement;

describe("device link page", () => {
	it("keeps the confirmation tick after a wrong code", async () => {
		vi.spyOn(Route, "useSearch").mockReturnValue({ user_code: "ABCD2345" } as never);
		const Page = Route.options.component as () => React.ReactElement;
		const container = document.body.appendChild(document.createElement("div"));
		await act(async () => {
			root = createRoot(container);
			root.render(<Page />);
		});

		const tick = () => document.querySelector("input[type=checkbox]") as HTMLInputElement;
		await act(async () => tick().click());
		expect(tick().checked).toBe(true);

		await act(async () => buttonNamed("Not me, deny").click());
		expect(document.querySelector("h1")?.textContent).toBe("That code didn't match");

		await act(async () => buttonNamed("Try another code").click());
		expect(tick().checked).toBe(true);
	});
});
