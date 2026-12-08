import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flush, type Rendered, render } from "../../../test/render";

const signInWithPassword = vi.hoisted(() =>
	vi.fn<(email: string, password: string) => Promise<void>>(),
);

vi.mock("@/utils/platform", () => ({ IS_WEB: true, IS_DESKTOP: true, IS_BROWSER: false }));
vi.mock("@/contexts/sync-context", () => ({
	useSyncContext: () => ({ signInWithPassword }),
}));
vi.mock("@/contexts/theme-context", () => ({ useTheme: () => ({ isEinkMode: false }) }));
vi.mock("@/services/sync", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/services/sync")>()),
	NATIVE_SYNC_ENABLED: true,
	openBrowserSignIn: vi.fn(async () => {}),
}));

const { SignInOptions } = await import("../sign-in-options");
const { PasswordSignInError } = await import("@/services/sync");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	signInWithPassword.mockReset();
});

async function type(label: string, value: string) {
	const field = [...(view?.container.querySelectorAll("input") ?? [])].find(
		(input) => view?.container.querySelector(`label[for="${input.id}"]`)?.textContent === label,
	);
	if (!field) throw new Error(`No input labelled ${label}`);
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

describe("SignInOptions in the desktop app (LESE-387)", () => {
	it("offers email and password beside the browser and the phone, with the app's sign-in errors", async () => {
		signInWithPassword.mockRejectedValueOnce(new PasswordSignInError("invalid-credentials"));
		view = await render(<SignInOptions />);
		expect(view.queryButton("Continue in your browser")).not.toBeNull();
		expect(view.queryButton("Sign in with your phone")).not.toBeNull();
		expect(view.text()).toContain("Sign in right here.");
		expect(view.queryButton("Enter code from your browser")).not.toBeNull();

		await act(async () => {
			view?.getButton(/^Sign in with email and password/).click();
		});
		await type("Email", " reader@example.com ");
		await type("Password", "secret-pass");
		await act(async () => {
			view?.container.querySelector("form")?.requestSubmit();
		});
		await flush();

		expect(signInWithPassword).toHaveBeenCalledWith("reader@example.com", "secret-pass");
		expect(view.text()).toContain("Wrong email or password.");
	});
});
