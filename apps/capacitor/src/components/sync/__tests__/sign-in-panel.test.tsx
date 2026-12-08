import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const sync = vi.hoisted(() => ({ SYNC_ENABLED: true, IS_WEB_BUILD: false }));
const context = vi.hoisted(() => ({ syncError: null as string | null }));

vi.mock("@/contexts/sync-context", () => ({ useSyncContext: () => context }));
vi.mock("@/services/sync", () => ({
	get SYNC_ENABLED() {
		return sync.SYNC_ENABLED;
	},
	get IS_WEB_BUILD() {
		return sync.IS_WEB_BUILD;
	},
	webSignInHref: (path: string) => `/login?next=${encodeURIComponent(path)}`,
}));
vi.mock("../sign-in-options", () => ({
	SignInOptions: () => <div data-testid="sign-in-options" />,
}));

const { SignInPanel } = await import("../sign-in-panel");

let view: Rendered | undefined;
beforeEach(() => {
	sync.SYNC_ENABLED = true;
	sync.IS_WEB_BUILD = false;
	context.syncError = null;
});
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const heading = () => view?.container.querySelector("h2")?.textContent;
const subtitle = () => view?.container.querySelector("header p")?.textContent;
const options = () => view?.container.querySelector("[data-testid=sign-in-options]");

describe("SignInPanel (LESE-405)", () => {
	it("titles the section Sign in, says what an account gives, and offers the ways in", async () => {
		view = await render(<SignInPanel benefit="Sync your library." />);
		expect(heading()).toBe("Sign in");
		expect(subtitle()).toBe("Sync your library.");
		expect(options()).not.toBeNull();
	});

	it("shows the last sign-in error above the options", async () => {
		context.syncError = "Sign-in rejected: invalid state";
		view = await render(<SignInPanel benefit="Sync your library." />);
		const error = view.container.querySelector("p.text-destructive");
		expect(error?.textContent).toBe("Sign-in rejected: invalid state");
		expect(error && options() && error.compareDocumentPosition(options() as Node) & 4).toBeTruthy();
	});

	it("says this build has no account support and offers nothing", async () => {
		sync.SYNC_ENABLED = false;
		view = await render(<SignInPanel benefit="Sync your library." />);
		expect(subtitle()).toBe("This build has no Lesefluss account support.");
		expect(options()).toBeNull();
	});

	it("links to the site's sign-in in the web build", async () => {
		sync.IS_WEB_BUILD = true;
		view = await render(<SignInPanel benefit="Sync your library." />);
		expect(options()).toBeNull();
		expect(view.container.querySelector("a")?.textContent).toBe("Sign in");
	});
});
