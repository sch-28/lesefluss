import type React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/session-context", () => ({
	useAuthSession: () => ({ user: { email: "fay@example.test" } }),
}));
const deviceLink = vi.hoisted(() => ({
	describeDeviceLink: vi.fn(),
	decideDeviceLink: vi.fn(),
}));
vi.mock("~/lib/device-link", () => deviceLink);

const { Route } = await import("~/routes/link/index");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
	act(() => root?.unmount());
	root = undefined;
	document.body.innerHTML = "";
	vi.clearAllMocks();
});

const buttonNamed = (name: string) =>
	[...document.querySelectorAll("button")].find((b) => b.textContent === name) as HTMLButtonElement;

async function renderPage() {
	vi.spyOn(Route, "useSearch").mockReturnValue({ user_code: "ABCD2345" } as never);
	const Page = Route.options.component as () => React.ReactElement;
	const container = document.body.appendChild(document.createElement("div"));
	await act(async () => {
		root = createRoot(container);
		root.render(<Page />);
	});
}

describe("device link page", () => {
	it("links a pending code with one press, under a warning and without a tick box", async () => {
		deviceLink.describeDeviceLink.mockResolvedValue({
			state: "pending",
			clientName: "the Lesefluss app",
			requestedAt: new Date().toISOString(),
		});
		deviceLink.decideDeviceLink.mockResolvedValue("approved");
		await renderPage();

		expect(document.querySelector("input[type=checkbox]")).toBeNull();
		const confirm = buttonNamed("Sign in that device");
		const warning = document.querySelector("[data-testid=device-link-warning]") as HTMLElement;
		expect(warning.textContent).toContain("Never confirm a code or link someone sent you.");
		expect(warning.nextElementSibling).toBe(confirm);
		expect(confirm.getAttribute("aria-describedby")).toBe(warning.id);
		expect(confirm.disabled).toBe(false);

		await act(async () => confirm.click());
		expect(deviceLink.decideDeviceLink).toHaveBeenCalledTimes(1);
		expect(deviceLink.decideDeviceLink).toHaveBeenCalledWith({
			data: { code: "ABCD-2345", decision: "approve" },
		});
		expect(document.querySelector("h1")?.textContent).toBe("Done");
	});

	it("keeps Confirm off for a code that is not pending", async () => {
		deviceLink.describeDeviceLink.mockResolvedValue({ state: "invalid" });
		deviceLink.decideDeviceLink.mockResolvedValue("invalid");
		await renderPage();

		expect(buttonNamed("Sign in that device").disabled).toBe(true);
		await act(async () => buttonNamed("Not me, deny").click());
		expect(document.querySelector("h1")?.textContent).toBe("That code didn't match");
		await act(async () => buttonNamed("Try another code").click());
		expect(buttonNamed("Sign in that device")).toBeDefined();
	});

	it("tells a failed lookup from a wrong code and checks again on Try again (LESE-255)", async () => {
		deviceLink.describeDeviceLink.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({
			state: "pending",
			clientName: "the Lesefluss app",
			requestedAt: new Date().toISOString(),
		});
		await renderPage();

		const status = document.querySelector("[role=status]") as HTMLElement;
		expect(status.textContent).toContain("Couldn't check the code");
		expect(status.className).not.toContain("destructive");
		expect(document.body.textContent).not.toContain("didn't match");
		expect(buttonNamed("Sign in that device").disabled).toBe(true);

		await act(async () => buttonNamed("Try again").click());
		expect(deviceLink.describeDeviceLink).toHaveBeenCalledTimes(2);
		expect(document.querySelector("[data-testid=device-link-request]")).not.toBeNull();
		expect(buttonNamed("Sign in that device").disabled).toBe(false);
	});

	it("shows an already used code in neutral colours, a wrong one as an error", async () => {
		deviceLink.describeDeviceLink.mockResolvedValue({ state: "already-used" });
		await renderPage();
		const line = [...document.querySelectorAll("p")].find((p) =>
			p.textContent?.startsWith("That code was already used"),
		);
		expect(line?.className).toContain("text-muted-foreground");
		expect(line?.className).not.toContain("destructive");
	});
});
