import type { BuddyReadSummary, ProfileView, SocialRelationships } from "@lesefluss/core";
import type React from "react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const state = vi.hoisted(() => ({
	view: null as unknown,
	friends: [] as SocialRelationships["friends"],
	reads: [] as unknown[],
	picker: null as null | { isOpen: boolean; inviteeIds?: readonly string[] },
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		children,
		to,
		params,
		search: _search,
		...rest
	}: React.ComponentProps<"a"> & {
		to: string;
		params?: { userId?: string };
		search?: unknown;
	}) => (
		<a href={params?.userId ? to.replace("$userId", params.userId) : to} {...rest}>
			{children}
		</a>
	),
}));
vi.mock("@/components/app-shell/page-header", () => ({ PageHeader: () => null }));
vi.mock("../social-gate", () => ({
	SocialGate: ({ children }: { children: React.ReactNode }) => children,
	Spinner: () => null,
	OfflineNotice: () => null,
}));
vi.mock("@/components/social/social-ui", async (original) => ({
	...(await original<object>()),
	useCurrentBook: () => null,
}));
vi.mock("@/components/speed-chip/speed-chip", () => ({
	SpeedChip: () => null,
	SpeedChipStatic: () => null,
}));
vi.mock("@/components/social/buddy-read-card", () => ({
	BuddyReadCard: ({ read }: { read: { id: string } }) => <p data-testid="buddy-read">{read.id}</p>,
}));
vi.mock("@/components/social/start-buddy-read-picker", () => ({
	StartBuddyReadPicker: (props: { isOpen: boolean; inviteeIds?: readonly string[] }) => {
		state.picker = props;
		return null;
	},
}));
vi.mock("@/components/social/report-sheet", () => ({ ReportSheet: () => null }));
vi.mock("@/services/social/cache", () => ({ useIsOnline: () => true }));
vi.mock("@/services/social/friends", () => ({
	socialErrorMessage: () => "error",
	useRemoveFriend: () => ({ mutate: vi.fn(), isPending: false }),
	useBlockUser: () => ({ mutate: vi.fn(), isPending: false }),
	useRelationships: () => ({
		data: { friends: state.friends, incoming: [], outgoing: [], blocked: [] },
		isPending: false,
		isError: false,
	}),
}));
vi.mock("@/services/social/buddy-reads", () => ({
	useBuddyReads: () => ({ data: state.reads, isPending: false, isError: false }),
}));
vi.mock("@/services/social/profile-view", () => ({
	useProfileView: () => ({ isPending: false, isError: false, data: state.view }),
}));

const { default: ProfilePage, buddyReadsWith, parseProfileSearch } = await import("../profile");

const person = (userId: string, name: string) => ({
	userId,
	handle: name.toLowerCase(),
	name,
	avatarUrl: null,
});

function profileWith(overrides: Partial<ProfileView> = {}, relation = "friend"): ProfileView {
	return {
		header: { identity: person("u2", "Ana"), relation, friendsSince: null },
		bio: null,
		friendCount: 1,
		sections: {},
		...overrides,
	} as unknown as ProfileView;
}

const read = (id: string, memberIds: string[], status = "in_progress") =>
	({
		id,
		status,
		members: [
			{ identity: person("me", "Me"), isSelf: true },
			...memberIds.map((m) => ({ identity: person(m, m), isSelf: false })),
		],
	}) as unknown as BuddyReadSummary;

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	state.picker = null;
});

const show = (tab: "books" | "friends" | "buddy-reads" | "stats") =>
	render(<ProfilePage userId="u2" isPreview={false} tab={tab} onTabChange={() => {}} />);
const medals = () => view?.container.querySelectorAll("[data-testid=milestone-medal]") ?? [];

describe("ProfilePage stats tab", () => {
	it("shows a friend's reached milestones, RSVP ones badged", async () => {
		state.view = profileWith({
			sections: {
				milestones: {
					reached: [
						{ kind: "words", threshold: 1_000_000, reachedAt: Date.UTC(2026, 10, 3, 12) },
						{ kind: "rsvpWpm", threshold: 500, reachedAt: Date.UTC(2026, 9, 1, 12) },
					],
					next: [],
				},
			},
		});
		view = await show("stats");
		expect(view.text()).toContain("Milestones");
		expect(medals()).toHaveLength(2);
		expect(view.text()).toContain("1M");
		expect(view.container.querySelector("[aria-label=RSVP]")).not.toBeNull();
	});

	it("skips a kind this app version does not know", async () => {
		state.view = profileWith({
			sections: {
				milestones: {
					reached: [
						{ kind: "pages" as never, threshold: 10, reachedAt: 0 },
						{ kind: "books", threshold: 5, reachedAt: Date.UTC(2026, 10, 3, 12) },
					],
					next: [],
				},
			},
		});
		view = await show("stats");
		expect(medals()).toHaveLength(1);
		expect(view.text()).toContain("books");
	});

	it("shows a friend only the selected stats, preferring them over the full set", async () => {
		state.view = profileWith({
			sections: {
				stats: {
					booksFinishedThisYear: 9,
					wordsRead: 1,
					readingTimeMs: null,
					readingSpeedWpm: 300,
					currentStreakDays: 5,
					longestStreakDays: 8,
				},
				selectedStats: { period: "all", booksFinished: 40 },
			},
		});
		view = await show("stats");
		expect(view.text()).toContain("Books finished");
		expect(view.text()).toContain("40");
		expect(view.text()).not.toContain("Day streak");
		expect(view.text()).not.toContain("300");
	});

	it("falls back to the full stats from an older server", async () => {
		state.view = profileWith({
			sections: {
				stats: {
					booksFinishedThisYear: 9,
					wordsRead: 1200,
					readingTimeMs: null,
					readingSpeedWpm: null,
					currentStreakDays: null,
					longestStreakDays: null,
				},
			},
		});
		view = await show("stats");
		expect(view.text()).toContain("Finished this year");
	});

	it("says so when the owner hides stats and milestones", async () => {
		state.view = profileWith();
		view = await show("stats");
		expect(view.text()).not.toContain("Milestones");
		expect(view.text()).toContain("doesn't show their reading stats");
	});
});

describe("ProfilePage friends tab", () => {
	it("lists all of one's own friends, each opening their profile", async () => {
		state.view = profileWith({}, "self");
		state.friends = Array.from({ length: 12 }, (_, i) => ({
			...person(`f${i}`, `Friend${i}`),
			since: 0,
			nowReading: null,
		}));
		state.friends[0] = {
			...person("f0", "Ada"),
			since: 0,
			nowReading: { key: "k", title: "Dune", author: null, cover: null, progressPercent: 42 },
		};
		view = await show("friends");
		const links = view.container.querySelectorAll(
			'[role=tabpanel] a[href^="/tabs/social/profile/"]',
		);
		expect(links).toHaveLength(12);
		expect(view.text()).toContain("Friends12");
		expect(view.text()).toContain("@ada · Dune, 42%");
	});

	it("says so when one has none", async () => {
		state.view = profileWith({}, "self");
		state.friends = [];
		view = await show("friends");
		expect(view.text()).toContain("No friends yet");
	});

	it("shows a friend's friends in common with the viewer, never their whole list", async () => {
		state.view = profileWith({ friendCount: 9, mutualFriends: [person("m1", "Mia")] });
		view = await show("friends");
		expect(view.text()).toContain("Friends9");
		expect(view.text()).toContain("1 in common");
		expect(view.text()).toContain("Ana's 7 other friends are not shown.");
		const links = view.container.querySelectorAll(
			'[role=tabpanel] a[href^="/tabs/social/profile/"]',
		);
		expect([...links].map((a) => a.getAttribute("href"))).toEqual(["/tabs/social/profile/m1"]);
	});

	it("says a friend keeps their friends private when the count is hidden", async () => {
		state.view = profileWith({ friendCount: undefined });
		view = await show("friends");
		expect(view.text()).toContain("Ana keeps their friends private.");
	});
});

describe("ProfilePage buddy reads tab", () => {
	it("on a friend's profile, lists only the viewer's buddy reads with that friend", async () => {
		state.view = profileWith();
		state.reads = [
			read("with-ana", ["u2"], "finished"),
			read("other", ["u9"]),
			read("both", ["u9", "u2"]),
		];
		view = await show("buddy-reads");
		const ids = [...view.container.querySelectorAll("[data-testid=buddy-read]")].map(
			(p) => p.textContent,
		);
		expect(ids).toEqual(["both", "with-ana"]);
	});

	it("on one's own profile, lists running and finished ones apart", async () => {
		state.view = profileWith({}, "self");
		state.reads = [read("a", ["u2"]), read("b", ["u9"], "finished")];
		view = await show("buddy-reads");
		expect(view.text()).toContain("1 active");
		expect(view.text()).toContain("Finished together");
	});
});

describe("ProfilePage header", () => {
	it("on a friend's profile, starts a buddy read with that friend ticked", async () => {
		state.view = profileWith();
		state.reads = [];
		view = await show("books");
		expect(view.queryButton(/Edit profile/)).toBeNull();
		await act(() => view?.getButton(/Start a buddy read/).click());
		expect(state.picker).toEqual(expect.objectContaining({ isOpen: true, inviteeIds: ["u2"] }));
	});

	it("on one's own profile, offers Edit profile and the friend preview", async () => {
		state.view = profileWith({}, "self");
		view = await show("books");
		const hrefs = [...view.container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
		expect(hrefs).toContain("/tabs/settings/social");
		expect(view.text()).toContain("Edit profile");
		expect(view.text()).toContain("Preview");
		expect(view.queryButton(/Start a buddy read/)).toBeNull();
	});
});

describe("buddyReadsWith", () => {
	it("keeps reads the friend is in, running ones first", () => {
		const reads = [read("done", ["u2"], "finished"), read("not", ["u3"]), read("run", ["u2"])];
		expect(buddyReadsWith(reads, "u2").map((r) => r.id)).toEqual(["run", "done"]);
	});

	it("ignores oneself as a member", () => {
		expect(buddyReadsWith([read("solo", [])], "me")).toEqual([]);
	});
});

describe("parseProfileSearch", () => {
	it("keeps a known tab and the friend preview, drops Books and anything unknown", () => {
		expect(parseProfileSearch({ tab: "friends", as: "friend" })).toEqual({
			tab: "friends",
			as: "friend",
		});
		expect(parseProfileSearch({ tab: "books" })).toEqual({});
		expect(parseProfileSearch({ tab: "bogus", as: "stranger" })).toEqual({});
		expect(parseProfileSearch({ tab: 5 })).toEqual({});
	});
});
