import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const state = vi.hoisted(() => ({ navigate: null as unknown, me: { userId: "me" } as unknown }));

vi.mock("@tanstack/react-router", () => ({
	Navigate: (props: unknown) => {
		state.navigate = props;
		return null;
	},
}));
vi.mock("@/components/app-shell/page-header", () => ({ PageHeader: () => null }));
vi.mock("../social-gate", () => ({
	SocialGate: ({ children }: { children: React.ReactNode }) => children,
	Spinner: () => <p>loading</p>,
}));
vi.mock("@/services/social/profile", () => ({
	useOwnSocialProfile: () => ({ data: state.me }),
}));

const { default: Page } = await import("../friends-redirect");

let view: Rendered | undefined;
afterEach(() => view?.unmount());

describe("the old Friends page", () => {
	it("replaces itself with the Friends tab of one's own profile", async () => {
		view = await render(<Page />);
		expect(state.navigate).toEqual({
			to: "/tabs/social/profile/$userId",
			params: { userId: "me" },
			search: { tab: "friends" },
			replace: true,
		});
	});
});
