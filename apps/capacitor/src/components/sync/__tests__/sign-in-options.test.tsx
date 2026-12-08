import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flush, type Rendered, render } from "../../../test/render";

const signInWithPassword = vi.hoisted(() =>
	vi.fn<(email: string, password: string) => Promise<void>>(),
);
const openBrowserSignIn = vi.hoisted(() => vi.fn(async () => {}));
const requestPasswordReset = vi.hoisted(() => vi.fn<(email: string) => Promise<void>>());
const signInWithCode = vi.hoisted(() => vi.fn<(pasted: string) => Promise<void>>());

const theme = vi.hoisted(() => ({ isEinkMode: false }));

vi.mock("@/contexts/sync-context", () => ({
	useSyncContext: () => ({ signInWithPassword, signInWithCode }),
}));
vi.mock("@/contexts/theme-context", () => ({ useTheme: () => theme }));

vi.mock("@/services/sync", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/services/sync")>();
	return {
		...actual,
		NATIVE_SYNC_ENABLED: true,
		openBrowserSignIn,
		requestPasswordReset,
	};
});

const { SignInOptions } = await import("../sign-in-options");
const { PasswordSignInError } = await import("@/services/sync");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	signInWithPassword.mockReset();
	signInWithCode.mockReset();
	theme.isEinkMode = false;
	openBrowserSignIn.mockClear();
	requestPasswordReset.mockReset();
	vi.unstubAllGlobals();
});

function input(label: string): HTMLInputElement {
	const el = [...(view?.container.querySelectorAll("label") ?? [])].find(
		(l) => l.textContent === label,
	);
	const id = el?.getAttribute("for");
	const field = id ? view?.container.querySelector<HTMLInputElement>(`#${CSS.escape(id)}`) : null;
	if (!field) throw new Error(`No input labelled ${label}`);
	return field;
}

async function type(field: HTMLInputElement, value: string) {
	await act(async () => {
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
		setter?.call(field, value);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

async function openEmailForm() {
	await act(async () => {
		view?.getButton(/^Sign in with email and password/).click();
	});
}

async function openCodePane() {
	await act(async () => {
		view?.getButton("Enter code from your browser").click();
	});
}

async function submit() {
	await act(async () => {
		view?.container.querySelector("form")?.requestSubmit();
	});
	await flush();
}

describe("SignInOptions", () => {
	it("keeps submit disabled until both fields are filled", async () => {
		view = await render(<SignInOptions />);
		await openEmailForm();
		expect(view.getButton("Sign in").disabled).toBe(true);

		await type(input("Email"), "reader@example.com");
		expect(view.getButton("Sign in").disabled).toBe(true);

		await type(input("Password"), "hunter22");
		expect(view.getButton("Sign in").disabled).toBe(false);
	});

	it("signs in with trimmed email and clears the password afterwards", async () => {
		let resolve!: () => void;
		signInWithPassword.mockReturnValue(
			new Promise<void>((r) => {
				resolve = r;
			}),
		);
		view = await render(<SignInOptions />);
		await openEmailForm();
		await type(input("Email"), "  reader@example.com ");
		await type(input("Password"), "hunter22");
		await submit();

		expect(signInWithPassword).toHaveBeenCalledWith("reader@example.com", "hunter22");
		expect(view.getButton("Signing in…").disabled).toBe(true);
		expect(input("Password").value).toBe("hunter22");

		await act(async () => resolve());
		await flush();
		expect(input("Password").value).toBe("");
	});

	it("shows the failure message inline and lets the user retry", async () => {
		signInWithPassword.mockRejectedValueOnce(new PasswordSignInError("email-not-verified"));
		view = await render(<SignInOptions />);
		await openEmailForm();
		await type(input("Email"), "reader@example.com");
		await type(input("Password"), "hunter22");
		await submit();

		expect(view.text()).toContain("Your email is not verified yet");
		expect(view.getButton("Sign in").disabled).toBe(false);

		await type(input("Password"), "hunter23");
		expect(view.text()).not.toContain("Your email is not verified yet");
	});

	it("tells the user when no browser could be opened", async () => {
		openBrowserSignIn.mockRejectedValueOnce(new Error("No Activity found"));
		view = await render(<SignInOptions />);

		await act(async () => {
			view?.getButton("Continue in your browser").click();
		});
		await flush();

		expect(view.text()).toContain("Couldn't open a browser on this device.");
		expect(view.getButton("Continue in your browser").disabled).toBe(false);
	});

	it("tells the user to install a keyring when the computer has none", async () => {
		const { SecretStorageUnavailableError, KEYRING_MISSING_MESSAGE } = await import(
			"@/services/secure-store"
		);
		openBrowserSignIn.mockRejectedValueOnce(new SecretStorageUnavailableError());
		view = await render(<SignInOptions />);

		await act(async () => {
			view?.getButton("Continue in your browser").click();
		});
		await flush();

		expect(view.text()).toContain(KEYRING_MISSING_MESSAGE);
		expect(view.text()).not.toContain("Couldn't open a browser");
	});

	it("keeps the email form collapsed until asked for", async () => {
		view = await render(<SignInOptions />);
		const toggle = view.getButton(/^Sign in with email and password/);
		expect(view.container.querySelector("input[type='email']")).toBeNull();
		expect(toggle.getAttribute("aria-expanded")).toBe("false");

		await openEmailForm();
		expect(input("Email")).toBeTruthy();
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		expect(
			view.container.querySelector("button[type='submit']")?.getAttribute("data-variant"),
		).toBe("default");
	});

	it("scrolls the opened email form into view, with Forgot password as a link", async () => {
		const scrolled: Element[] = [];
		const scrollIntoView = vi
			.spyOn(Element.prototype, "scrollIntoView")
			.mockImplementation(function (this: Element) {
				scrolled.push(this);
			});
		try {
			view = await render(<SignInOptions />);
			expect(scrollIntoView).not.toHaveBeenCalled();
			await openEmailForm();
			const form = view.container.querySelector("form");
			expect(scrolled).toHaveLength(1);
			expect(scrolled[0]?.contains(form)).toBe(true);
			expect(view.getButton("Forgot password?").getAttribute("data-variant")).toBe("link");
			// Desktop: flush with the fields' left edge, no padding or border indent (LESE-405).
			expect(view.getButton("Forgot password?").className.split(" ")).toEqual(
				expect.arrayContaining(["md:self-start", "md:px-0", "md:border-0"]),
			);
		} finally {
			scrollIntoView.mockRestore();
		}
	});

	it("lists browser, phone, email and code as equal rows, the phone first in e-ink mode", async () => {
		const rows = () =>
			[
				...(view?.container.querySelectorAll<HTMLButtonElement>(
					"[data-orientation] > div > button, [data-orientation] > button, [data-orientation] h3 > button",
				) ?? []),
			].map((b) => b.getAttribute("aria-label"));
		const solidRow = () =>
			view?.container
				.querySelector(".bg-primary.text-primary-foreground")
				?.closest("button")
				?.getAttribute("aria-label");
		view = await render(<SignInOptions />);
		expect(rows()).toEqual([
			"Continue in your browser",
			"Sign in with your phone",
			"Sign in with email and password",
			"Enter code from your browser",
		]);
		expect(solidRow()).toBe("Continue in your browser");
		view.unmount();

		theme.isEinkMode = true;
		view = await render(<SignInOptions />);
		expect(rows().slice(0, 2)).toEqual(["Sign in with your phone", "Continue in your browser"]);
		expect(solidRow()).toBe("Sign in with your phone");
	});

	it("opens one pane at a time", async () => {
		view = await render(<SignInOptions />);
		await openEmailForm();
		expect(view.container.querySelector("input[type='email']")).not.toBeNull();
		await openCodePane();
		expect(view.container.querySelector("input[type='email']")).toBeNull();
		expect(input("Code from the browser page")).toBeTruthy();
		expect(view.getButton(/^Sign in with email and password/).getAttribute("aria-expanded")).toBe(
			"false",
		);
	});

	it("runs the pre-hook before opening the browser sign-in", async () => {
		const calls: string[] = [];
		const beforeBrowserSignIn = vi.fn(async () => {
			calls.push("before");
		});
		openBrowserSignIn.mockImplementation(async () => {
			calls.push("open");
		});
		view = await render(<SignInOptions beforeBrowserSignIn={beforeBrowserSignIn} />);

		await act(async () => {
			view?.getButton("Continue in your browser").click();
		});
		await flush();

		expect(calls).toEqual(["before", "open"]);
	});

	it("sends a reset link for the typed email from Forgot password", async () => {
		requestPasswordReset.mockResolvedValue();
		view = await render(<SignInOptions />);
		await openEmailForm();
		await act(async () => {
			view?.getButton("Forgot password?").click();
		});
		expect(view.container.querySelector("input[type='password']")).toBeNull();

		await type(input("Email"), " reader@example.com ");
		await submit();

		expect(requestPasswordReset).toHaveBeenCalledWith("reader@example.com");
		expect(signInWithPassword).not.toHaveBeenCalled();
		expect(view.text()).toContain("If reader@example.com has an account");

		await act(async () => {
			view?.getButton("Back to sign in").click();
		});
		expect(input("Password")).toBeTruthy();
	});

	it("shows why a reset link could not be sent", async () => {
		const { PasswordResetError } = await import("@/services/sync");
		requestPasswordReset.mockRejectedValueOnce(new PasswordResetError("rate-limited"));
		view = await render(<SignInOptions />);
		await openEmailForm();
		await act(async () => {
			view?.getButton("Forgot password?").click();
		});
		await type(input("Email"), "reader@example.com");
		await submit();

		expect(view.text()).toContain("Too many attempts");
		expect(view.getButton("Send reset link").disabled).toBe(false);
	});

	it("offers no code row where the browser sign-in leaves the screen (onboarding, LESE-406)", async () => {
		view = await render(<SignInOptions offersCode={false} />);
		expect(view.queryButton("Enter code from your browser")).toBeNull();
		expect(view.queryButton(/^Sign in with email and password/)).not.toBeNull();
	});

	it("keeps each busy label the width of its idle label (LESE-406)", async () => {
		const labels = () =>
			[...(view?.container.querySelectorAll("[data-slot=busy-label]") ?? [])].map((l) => [
				l.textContent,
				l.getAttribute("data-reserve"),
			]);
		view = await render(<SignInOptions />);
		await openEmailForm();
		expect(labels()).toEqual([
			["Open browser", "Opening browser…"],
			["Sign in", "Signing in…"],
		]);
		await openCodePane();
		expect(labels()).toEqual([
			["Open browser", "Opening browser…"],
			["Sign in", "Signing in…"],
		]);
	});

	it("does not offer phone sign-in on a phone", async () => {
		vi.stubGlobal("screen", { width: 412, height: 915 });
		const matchMedia = window.matchMedia;
		window.matchMedia = ((query: string) => ({
			...matchMedia(query),
			matches: query === "(pointer: coarse)",
		})) as typeof window.matchMedia;
		try {
			view = await render(<SignInOptions />);
			expect(view.text()).toContain("Continue in your browser");
			expect(view.text()).not.toContain("Sign in with your phone");
		} finally {
			window.matchMedia = matchMedia;
		}
	});

	describe("the code pane (LESE-399)", () => {
		const CODE = `${"a".repeat(43)}.0b7e4d1c-2f9a-4e8b-9c3d-5a6f7e8d9c0b`;

		it("keeps Sign in disabled while the field is empty and redeems the pasted code", async () => {
			signInWithCode.mockResolvedValue();
			view = await render(<SignInOptions />);
			await openCodePane();
			const field = input("Code from the browser page");
			expect(field.getAttribute("autocomplete")).toBe("off");
			expect(field.getAttribute("spellcheck")).toBe("false");
			expect(view.getButton("Sign in").disabled).toBe(true);

			await type(field, CODE);
			expect(view.getButton("Sign in").disabled).toBe(false);
			await submit();
			expect(signInWithCode).toHaveBeenCalledWith(CODE);
			expect(input("Code from the browser page").value).toBe("");
		});

		it("says at the field that a malformed code is not a code, before any request", async () => {
			view = await render(<SignInOptions />);
			await openCodePane();
			const field = input("Code from the browser page");
			await type(field, "hello");
			await act(async () => {
				field.focus();
				field.blur();
			});
			expect(view.text()).toContain("That doesn't look like a sign-in code.");
			await submit();
			expect(signInWithCode).not.toHaveBeenCalled();
			expect(field.getAttribute("aria-invalid")).toBe("true");
		});

		it("shows the redeem error at the field and keeps the code for another try", async () => {
			const { PastedCodeError } = await import("@/services/sync");
			signInWithCode.mockRejectedValueOnce(new PastedCodeError("other-sign-in"));
			view = await render(<SignInOptions />);
			await openCodePane();
			await type(input("Code from the browser page"), CODE);
			await submit();
			expect(view.text()).toContain("This code is from another sign-in.");
			expect(input("Code from the browser page").value).toBe(CODE);
			expect(view.getButton("Sign in").disabled).toBe(false);
		});

		it("fills the field from the clipboard with Paste, and hides Paste without clipboard access", async () => {
			vi.stubGlobal("navigator", {
				...navigator,
				clipboard: { readText: vi.fn(async () => ` ${CODE}\n`) },
			});
			view = await render(<SignInOptions />);
			await openCodePane();
			await act(async () => {
				view?.getButton("Paste").click();
			});
			await flush();
			expect(input("Code from the browser page").value).toBe(CODE);
			view.unmount();

			vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
			view = await render(<SignInOptions />);
			await openCodePane();
			expect(view.queryButton("Paste")).toBeNull();
		});

		it("does not call a half-typed code wrong when the user moves on to Paste (LESE-406)", async () => {
			vi.stubGlobal("navigator", {
				...navigator,
				clipboard: { readText: vi.fn(async () => CODE) },
			});
			view = await render(<SignInOptions />);
			await openCodePane();
			const field = input("Code from the browser page");
			await type(field, "hel");
			await act(async () => {
				field.focus();
				view?.getButton("Paste").focus();
			});
			expect(field.getAttribute("aria-invalid")).toBeNull();
		});

		it("gives the help line the room of the longest error, so the buttons stay put (LESE-406)", async () => {
			const { PASTED_CODE_MESSAGES } = await import("@/services/sync");
			view = await render(<SignInOptions />);
			await openCodePane();
			const help = view.container.querySelector("[data-slot=field-description]");
			const cell = help?.parentElement;
			const spacer = cell?.querySelector("[aria-hidden]");
			expect(spacer?.className).toContain("invisible");
			const longest = Math.max(...Object.values(PASTED_CODE_MESSAGES).map((m) => m.length));
			expect(spacer?.textContent?.length).toBeGreaterThanOrEqual(longest);
		});
	});
});
