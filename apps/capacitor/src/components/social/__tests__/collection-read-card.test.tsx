import type { CollectionRead } from "@lesefluss/core";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";
import type { TrackRider } from "../buddy-track";

const state = vi.hoisted(() => ({
	read: { data: undefined as unknown, isError: false },
	set: vi.fn(),
	start: vi.fn(),
	join: vi.fn(),
	syncNow: vi.fn(async () => {}),
	getBook: vi.fn(),
}));

vi.mock("@/services/db/queries", () => ({ queries: { getBook: state.getBook } }));

vi.mock("../../../services/social/collection-reads", () => ({
	collectionReadFailureMessage: () => "failed",
	useCollectionRead: () => state.read,
	useSetCollectionRead: () => ({ mutate: state.set, isPending: false }),
	useStartCollectionReadPlace: () => ({ mutate: state.start, isPending: false }),
	useJoinCollectionReadPlace: () => ({ mutate: state.join, isPending: false }),
}));
vi.mock("@/contexts/sync-context", () => ({ useSyncContext: () => ({ syncNow: state.syncNow }) }));
vi.mock("../../toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../buddy-track", () => ({
	BuddyTrack: ({ riders }: { riders: TrackRider[] }) => (
		<ul data-testid="riders">
			{riders.map((r) => (
				<li key={r.key}>{`${r.label ?? ""}@${Math.round(r.percent)}`}</li>
			))}
		</ul>
	),
}));

const { CollectionReadCards, ridersOf, skippedNote, trackPercent } = await import(
	"../collection-read-card"
);

const me = { userId: "me", name: "Jan", handle: "jan", avatarUrl: null };
const anna = { userId: "anna", name: "Anna", handle: "anna", avatarUrl: null };
const place = (index: number, title: string) => ({ index, number: index + 1, title });

function track(next: Partial<NonNullable<CollectionRead["next"]>>): CollectionRead {
	return {
		shareId: "s1",
		version: 3,
		entryCount: 20,
		members: [
			{
				identity: me,
				isSelf: true,
				current: place(11, "X-Men #2"),
				finishedCount: 11,
				viewerBookId: "b12",
			},
			{
				identity: anna,
				isSelf: false,
				current: place(8, "Avengers #1"),
				finishedCount: 8,
				viewerBookId: "b9",
			},
		],
		lastShared: place(10, "X-Men #1"),
		next: {
			place: place(11, "X-Men #2"),
			state: "start",
			mine: "reading",
			theirs: "unread",
			buddyReadId: null,
			inviteId: null,
			bookId: "b12",
			...next,
		},
		skipped: [place(13, "Avengers #4")],
		skippedCount: 1,
	};
}

describe("reading a shared list together", () => {
	let view: Rendered;
	const onOpenBook = vi.fn();
	const onOpenBuddyRead = vi.fn();
	const show = (stateOf: "active" | "invited_by_them" | "invited_by_me") =>
		render(
			<CollectionReadCards
				items={[{ shareId: "s1", friend: anna, state: stateOf }]}
				onOpenBook={onOpenBook}
				onOpenBuddyRead={onOpenBuddyRead}
			/>,
		);
	const click = (name: string | RegExp) => act(async () => view.getButton(name).click());

	beforeEach(() => {
		state.read = { data: track({}), isError: false };
		for (const fn of [state.set, state.start, state.join, onOpenBook, onOpenBuddyRead]) {
			fn.mockReset();
		}
		state.syncNow.mockReset().mockResolvedValue(undefined);
		state.getBook.mockReset().mockResolvedValue({ id: "copy1" });
	});
	afterEach(() => view?.unmount());

	it("shows where each is and offers the next place without holding anyone back", async () => {
		view = await show("active");
		expect(view.text()).toContain("Reading together with Anna");
		expect(view.container.querySelector('[data-testid="riders"]')?.textContent).toBe(
			"You · #12, Anna · #9@55@40",
		);
		expect(view.text()).toContain(
			"You and Anna both finished #11 X-Men #1. #12 X-Men #2 is next. You are already in it; Anna can join any time.",
		);
		expect(view.text()).toContain(
			"#14 Avengers #4 is missing for both of you and is skipped. Nobody waits: either of you can read ahead.",
		);
		await click("Start #12 together");
		expect(state.start.mock.calls[0]?.[0]).toEqual({ shareId: "s1", index: 11, version: 3 });
		await act(async () =>
			state.start.mock.calls[0]?.[1].onSuccess({ buddyReadId: "br1", bookId: null }),
		);
		expect(onOpenBook).toHaveBeenCalledWith("b12");
		expect(state.syncNow).not.toHaveBeenCalled();
	});

	it("joins the place the friend started, with a copy when there is no own book", async () => {
		state.read = { data: track({ state: "join", inviteId: "i1", bookId: null }), isError: false };
		view = await show("active");
		await click("Join #12");
		expect(state.join.mock.calls[0]?.[0]).toBe("i1");
		await act(async () =>
			state.join.mock.calls[0]?.[1].onSuccess({ buddyReadId: "br1", bookId: "copy1" }),
		);
		expect(state.syncNow).toHaveBeenCalled();
		expect(onOpenBook).toHaveBeenCalledWith("copy1");
		expect(onOpenBuddyRead).not.toHaveBeenCalled();
	});

	it("goes to the buddy read when the joined copy did not arrive", async () => {
		state.read = { data: track({ state: "join", inviteId: "i1", bookId: null }), isError: false };
		state.getBook.mockResolvedValue(undefined);
		view = await show("active");
		await click("Join #12");
		await act(async () =>
			state.join.mock.calls[0]?.[1].onSuccess({ buddyReadId: "br1", bookId: "copy1" }),
		);
		expect(onOpenBook).not.toHaveBeenCalled();
		expect(onOpenBuddyRead).toHaveBeenCalledWith("br1");
	});

	it("asks again through the place when the invite to it lapsed", async () => {
		state.read = { data: track({ state: "join", inviteId: null }), isError: false };
		view = await show("active");
		await click("Join #12");
		expect(state.join).not.toHaveBeenCalled();
		expect(state.start.mock.calls[0]?.[0]).toEqual({ shareId: "s1", index: 11, version: 3 });
		await act(async () =>
			state.start.mock.calls[0]?.[1].onSuccess({ buddyReadId: "br1", bookId: "b12" }),
		);
		expect(onOpenBook).toHaveBeenCalledWith("b12");
		expect(state.syncNow).not.toHaveBeenCalled();
	});

	it("puts a member who holds none of the list at the start, not at the end", async () => {
		const data = track({});
		data.members[1] = {
			...(data.members[1] as CollectionRead["members"][number]),
			current: null,
			finishedCount: 0,
		};
		data.members[0] = {
			...(data.members[0] as CollectionRead["members"][number]),
			current: null,
			finishedCount: 20,
		};
		state.read = { data, isError: false };
		view = await show("active");
		expect(view.container.querySelector('[data-testid="riders"]')?.textContent).toBe(
			"You · done@100Anna · no books yet@0",
		);
	});

	it("offers nothing to start on a place only the friend has", async () => {
		state.read = { data: track({ state: "theirs", bookId: null }), isError: false };
		view = await show("active");
		expect(view.queryButton(/#12/)).toBeNull();
		expect(view.text()).toContain("Only Anna has a book for it");
	});

	it("stops only after a confirm", async () => {
		view = await show("active");
		await click("Stop");
		expect(state.set).not.toHaveBeenCalled();
		const confirm = [...document.querySelectorAll("button")].find(
			(b) => b.textContent === "Stop" && !view.container.contains(b),
		);
		await act(async () => confirm?.click());
		expect(state.set.mock.calls[0]?.[0]).toEqual({ shareId: "s1", action: "leave" });
	});

	it("shows nothing once the track is gone", async () => {
		state.read = { data: undefined, isError: true };
		view = await show("active");
		expect(view.container.querySelector('[data-testid="collection-read-card"]')).toBeNull();
	});

	it("answers an ask, or takes one's own back", async () => {
		view = await show("invited_by_them");
		await click("Read together");
		expect(state.set.mock.calls[0]?.[0]).toEqual({ shareId: "s1", action: "join" });
		await click("Not now");
		expect(state.set.mock.calls[1]?.[0]).toEqual({ shareId: "s1", action: "leave" });
		view.unmount();
		view = await show("invited_by_me");
		expect(view.queryButton("Read together")).toBeNull();
		await click("Take back");
		expect(state.set.mock.calls[2]?.[0]).toEqual({ shareId: "s1", action: "leave" });
	});

	it("fills the track with what was read: empty before the first entry, full once through", () => {
		expect(trackPercent({ current: place(0, "A"), finishedCount: 0 }, 1)).toBe(0);
		expect(trackPercent({ current: place(0, "A"), finishedCount: 0 }, 4)).toBe(0);
		expect(trackPercent({ current: place(2, "C"), finishedCount: 2 }, 4)).toBe(50);
		expect(trackPercent({ current: null, finishedCount: 1 }, 1)).toBe(100);
		expect(trackPercent({ current: null, finishedCount: 0 }, 1)).toBe(0);
	});

	it("moves the friend's avatar beside the reader's when both are on one entry", () => {
		const both = (selfAt: number, friendAt: number, entryCount: number) =>
			ridersOf(
				[
					{
						identity: me,
						isSelf: true,
						current: place(selfAt, "A"),
						finishedCount: selfAt,
						viewerBookId: null,
					},
					{
						identity: anna,
						isSelf: false,
						current: place(friendAt, "A"),
						finishedCount: friendAt,
						viewerBookId: null,
					},
				],
				entryCount,
			);
		const [selfAtStart, friendAtStart] = both(0, 0, 1);
		expect(selfAtStart?.nudgePx).toBeUndefined();
		expect(friendAtStart?.nudgePx, "a whole avatar beside the reader").toBe(36);
		expect(selfAtStart?.label).toBe("You · #1, Anna · #1");
		expect(both(9, 9, 10)[1]?.nudgePx).toBe(-36);
		expect(both(5, 4, 10)[1]?.nudgePx).toBe(0);

		const [selfNearStart, friendAtTrackStart] = both(1, 0, 20);
		expect(friendAtTrackStart?.nudgePx, "never pushed off the track's start").toBe(0);
		expect(selfNearStart?.nudgePx).toBe(36);
		const [selfInside, friendNearStart] = both(3, 2, 20);
		expect(friendNearStart?.nudgePx, "a whole avatar outwards would pass the padding").toBe(0);
		expect(selfInside?.nudgePx).toBe(36);
		const [selfNearEnd, friendAtTrackEnd] = ridersOf(
			[
				{
					identity: me,
					isSelf: true,
					current: place(19, "A"),
					finishedCount: 19,
					viewerBookId: null,
				},
				{ identity: anna, isSelf: false, current: null, finishedCount: 20, viewerBookId: null },
			],
			20,
		);
		expect(friendAtTrackEnd?.nudgePx, "never pushed off the track's end").toBe(0);
		expect(selfNearEnd?.nudgePx).toBe(-36);
	});

	it("keeps one primary button on the card: the next place's action is not primary", async () => {
		view = await show("active");
		expect(view.getButton("Start #12 together").dataset.variant).toBe("outline");
		expect(view.container.querySelector('[data-variant="default"]')).toBeNull();
		view.unmount();
		view = await show("invited_by_them");
		expect(view.container.querySelector('[data-variant="default"]')).toBeNull();
	});

	it("names the first skipped places and counts the rest", () => {
		expect(skippedNote({ skipped: [], skippedCount: 0 })).toBe(
			"Nobody waits: either of you can read ahead.",
		);
		expect(
			skippedNote({ skipped: [place(1, "A"), place(2, "B"), place(4, "C")], skippedCount: 5 }),
		).toBe(
			"#2 A, #3 B, #5 C and 2 more are missing for both of you and are skipped. Nobody waits: either of you can read ahead.",
		);
	});
});
