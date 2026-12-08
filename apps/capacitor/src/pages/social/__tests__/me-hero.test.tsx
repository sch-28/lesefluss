import type { OwnSocialProfile } from "@lesefluss/core";
import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		children,
		to,
		params,
		search,
		...rest
	}: React.ComponentProps<"a"> & {
		to: string;
		params?: { userId?: string };
		search?: { tab?: string };
	}) => (
		<a
			href={`${params?.userId ? to.replace("$userId", params.userId) : to}${search?.tab ? `?tab=${search.tab}` : ""}`}
			{...rest}
		>
			{children}
		</a>
	),
}));
vi.mock("@/components/social/social-ui", () => ({
	useCurrentBook: () => ({ title: "Dune", coverSrc: null, percent: 40 }),
}));
vi.mock("@/services/db/hooks", () => ({
	queryHooks: { useStatsStreak: () => ({ data: { current: 6 } }) },
}));
vi.mock("@/services/social/buddy-reads", () => ({
	useBuddyReads: () => ({ data: [{ status: "in_progress" }, { status: "finished" }] }),
}));

const { MeHero } = await import("../me-hero");

let view: Rendered | undefined;
afterEach(() => view?.unmount());

describe("MeHero", () => {
	it("leads each count to its own list and the identity to one's profile", async () => {
		view = await render(
			<MeHero
				me={{ userId: "me", name: "Ana", handle: "ana" } as OwnSocialProfile}
				friendCount={4}
			/>,
		);
		const href = (id: string) =>
			view?.container.querySelector(`[data-testid=${id}]`)?.getAttribute("href");
		expect(href("me-hero-friends")).toBe("/tabs/social/profile/me?tab=friends");
		expect(href("me-hero-buddy-reads")).toBe("/tabs/social/buddy-reads");
		expect(href("me-hero-streak")).toBe("/tabs/stats");
		expect(
			view.container.querySelector('a[href="/tabs/social/profile/me"]')?.textContent,
		).toContain("@ana");
		expect(view.text()).toContain("4Friends");
		expect(view.text()).toContain("1Buddy reads");
		expect(view.text()).toContain("6Day streak");
		expect(view.text()).not.toContain("Dune");
	});
});
