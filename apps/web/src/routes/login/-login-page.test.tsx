import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const search = vi.hoisted(() => ({ current: {} as { redirect?: string; error?: string } }));
const navigate = vi.hoisted(() => vi.fn(async () => {}));
const social = vi.hoisted(() => vi.fn(async () => ({ error: null })));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: Record<string, unknown>) => ({
		options,
		useSearch: () => search.current,
	}),
	Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
	useNavigate: () => navigate,
	useRouter: () => ({ invalidate: vi.fn() }),
}));
vi.mock("~/lib/auth-client", () => ({
	sendVerificationEmail: vi.fn(),
	signIn: { social, email: vi.fn() },
	signUp: { email: vi.fn() },
}));
vi.mock("~/lib/session-context", () => ({ useAuthSession: () => null }));

const { Route } = await import("./index");
const LoginPage = Route.options.component as () => React.ReactElement;

let root: Root | undefined;
afterEach(() => {
	act(() => root?.unmount());
	root = undefined;
	document.body.innerHTML = "";
	navigate.mockClear();
	social.mockClear();
});

async function renderLogin(next: { redirect?: string; error?: string }) {
	search.current = next;
	const host = document.body.appendChild(document.createElement("div"));
	root = createRoot(host);
	await act(async () => root?.render(<LoginPage />));
}

const notice = () => document.querySelector("[data-testid=verify-email-first]");
const button = (name: string) =>
	[...document.querySelectorAll("button")].find((b) => b.textContent?.includes(name)) as
		| HTMLButtonElement
		| undefined;

describe("login page after a refused social sign-in", () => {
	it("shows the verify-email notice only for the not-linked code", async () => {
		await renderLogin({});
		expect(notice()).toBeNull();
		act(() => root?.unmount());
		await renderLogin({ error: "account_not_linked" });
		expect(notice()).not.toBeNull();
	});

	it("shows a generic failure line for any other code, never the code itself", async () => {
		await renderLogin({ error: "social_failed" });
		expect(notice()).toBeNull();
		const alerts = [...document.querySelectorAll("[role=alert]")].map((a) => a.textContent);
		expect(alerts.some((t) => t?.includes("did not finish"))).toBe(true);
		expect(document.body.textContent).not.toContain("social_failed");
	});

	it("dismissing drops the code from the address and keeps the redirect", async () => {
		await renderLogin({ error: "account_not_linked", redirect: "/invite/abc" });
		await act(async () => button("Sign in with password")?.click());
		expect(navigate).toHaveBeenCalledWith({
			to: "/login",
			search: { redirect: "/invite/abc" },
			replace: true,
		});
	});

	it("sends a failed Google sign-in back to the login page, with the redirect when one came in", async () => {
		await renderLogin({});
		await act(async () => button("Continue with Google")?.click());
		expect(social).toHaveBeenLastCalledWith(
			expect.objectContaining({ provider: "google", errorCallbackURL: "/login" }),
		);
		act(() => root?.unmount());
		await renderLogin({ redirect: "/invite/abc" });
		await act(async () => button("Continue with Google")?.click());
		expect(social).toHaveBeenLastCalledWith(
			expect.objectContaining({ errorCallbackURL: "/login?redirect=%2Finvite%2Fabc" }),
		);
	});
});
