import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const state = vi.hoisted(() => ({
	syncEnabled: true,
	sync: { isLoggedIn: false, isSessionResolved: true, userEmail: null as string | null },
	profile: { isPending: false, data: undefined as unknown },
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		to,
		params,
		children,
		...rest
	}: {
		to: string;
		params?: Record<string, string>;
		children: React.ReactNode;
	}) => (
		<a href={to.replace("$userId", params?.userId ?? "")} {...rest}>
			{children}
		</a>
	),
}));
vi.mock("../../../contexts/sync-context", () => ({ useSyncContext: () => state.sync }));
vi.mock("../../../services/social/profile", () => ({
	useOwnSocialProfile: () => state.profile,
}));
vi.mock("../../../services/sync", () => ({
	get SYNC_ENABLED() {
		return state.syncEnabled;
	},
}));

const { SidebarProfile } = await import("../sidebar-profile");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	state.syncEnabled = true;
	state.sync = { isLoggedIn: false, isSessionResolved: true, userEmail: null };
	state.profile = { isPending: false, data: undefined };
});

const signedIn = (profile: Record<string, unknown> | undefined) => {
	state.sync = { isLoggedIn: true, isSessionResolved: true, userEmail: "mara@example.com" };
	state.profile = { isPending: false, data: profile };
};

const link = () => view?.container.querySelector("a");

describe("SidebarProfile (LESE-401)", () => {
	it("signed in, opens the own profile with the name in its accessible name and the handle shown", async () => {
		signedIn({ userId: "u1", name: "Mara Klein", handle: "mara", avatarUrl: null });
		view = await render(<SidebarProfile isCollapsed={false} />);
		expect(link()?.getAttribute("href")).toBe("/tabs/social/profile/u1");
		expect(link()?.getAttribute("aria-label")).toBe("Your profile: Mara Klein");
		expect(link()?.textContent).toContain("Mara Klein");
		expect(link()?.textContent).toContain("@mara");
	});

	it("without a handle yet, shows the email's name part as the second line", async () => {
		signedIn({ userId: "u1", name: "Mara Klein", handle: null, avatarUrl: null });
		view = await render(<SidebarProfile isCollapsed={false} />);
		expect(link()?.textContent).toContain("mara");
		expect(link()?.textContent).not.toContain("@");
	});

	it("signed out, offers Sign in through Cloud sync", async () => {
		view = await render(<SidebarProfile isCollapsed={false} />);
		expect(link()?.getAttribute("href")).toBe("/tabs/settings/sync");
		expect(link()?.textContent).toContain("Sign in");
	});

	it("collapsed, shows the avatar alone and keeps the name for screen readers and the tooltip", async () => {
		view = await render(<SidebarProfile isCollapsed />);
		expect(link()?.getAttribute("aria-label")).toBe("Sign in");
		expect(link()?.title).toBe("Sign in");
		expect(link()?.textContent).toBe("");

		view.unmount();
		signedIn({ userId: "u1", name: "Mara Klein", handle: "mara", avatarUrl: null });
		view = await render(<SidebarProfile isCollapsed />);
		expect(link()?.getAttribute("aria-label")).toBe("Your profile: Mara Klein");
		expect(link()?.textContent).not.toContain("@mara");
	});

	it("while the session or profile loads, reserves the row instead of rendering nothing", async () => {
		state.sync = { isLoggedIn: true, isSessionResolved: true, userEmail: "mara@example.com" };
		state.profile = { isPending: true, data: undefined };
		view = await render(<SidebarProfile isCollapsed={false} />);
		const pending = view.container.querySelector('[data-testid="sidebar-profile-pending"]');
		expect(pending?.className).toContain("h-12");
		expect(link()).toBeNull();
	});

	it("reserves the row while the session is unresolved", async () => {
		state.sync = { isLoggedIn: false, isSessionResolved: false, userEmail: null };
		view = await render(<SidebarProfile isCollapsed={false} />);
		expect(view.container.querySelector('[data-testid="sidebar-profile-pending"]')).not.toBeNull();
		expect(link()).toBeNull();
	});

	it("when the profile failed to load, still leads to Social with the account's name", async () => {
		signedIn(undefined);
		view = await render(<SidebarProfile isCollapsed={false} />);
		expect(link()?.getAttribute("href")).toBe("/tabs/social");
		expect(link()?.getAttribute("aria-label")).toBe("Your profile: mara@example.com");
	});

	it("renders nothing in a build without a sync server", async () => {
		state.syncEnabled = false;
		view = await render(<SidebarProfile isCollapsed={false} />);
		expect(view.container.innerHTML).toBe("");
	});
});
