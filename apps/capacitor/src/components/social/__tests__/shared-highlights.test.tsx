import type { FeedItem, ProfileHighlight } from "@lesefluss/core";
import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../../test/render";

const feed = vi.hoisted(() => ({ items: [] as FeedItem[] }));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
}));
vi.mock("../../../services/social/feed", () => ({
	useFeed: () => ({ data: { pages: [{ items: feed.items }] }, isPending: false, isError: false }),
	useDeleteFeedEvent: () => ({ mutate: vi.fn() }),
}));
vi.mock("../../../services/social/cache", () => ({ useIsOnline: () => true }));
vi.mock("../report-sheet", () => ({
	ReportSheet: ({ target }: { target: { type: string; subjectId?: string } | null }) =>
		target ? <div data-testid="report">{`${target.type}:${target.subjectId}`}</div> : null,
}));
vi.mock("../../action-sheet", () => ({
	ActionSheet: (p: { open: boolean; items: { label: string; onSelect: () => void }[] }) =>
		p.open ? (
			<div>
				{p.items.map((i) => (
					<button key={i.label} type="button" onClick={i.onSelect}>
						{i.label}
					</button>
				))}
			</div>
		) : null,
}));

const { ProfileHighlights } = await import("../profile-highlights");
const { ActivityFeed } = await import("../activity-feed");

const shared: ProfileHighlight = {
	highlightId: "h1",
	snippet: "Break the chains.",
	note: null,
	isSpoiler: true,
	sharedOn: "2026-12-20",
	book: { title: "Morning Star", author: "Pierce Brown" },
};

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("ProfileHighlights", () => {
	it("blurs a spoiler until tapped, keeping the attribution in view", async () => {
		view = await render(
			<ProfileHighlights highlights={[shared]} isOwn={false} onReport={vi.fn()} />,
		);
		const cover = view.container.querySelector<HTMLElement>("[data-testid=spoiler-cover]");
		expect(cover?.textContent).toContain("tap to reveal");
		expect(view.text()).toContain("Morning Star");
		if (!cover) throw new Error("no spoiler cover");
		await click(cover);
		expect(view.container.querySelector("[data-testid=spoiler-cover]")).toBeNull();
		expect(view.container.querySelector(".blur-sm")).toBeNull();
	});

	it("shows the owner an empty state, and others nothing", async () => {
		view = await render(<ProfileHighlights highlights={[]} isOwn />);
		expect(view.text()).toContain("Share a highlight from any book");
		view.unmount();
		view = await render(<ProfileHighlights highlights={[]} isOwn={false} />);
		expect(view.text()).toBe("");
		view.unmount();
		view = await render(<ProfileHighlights highlights={undefined} isOwn />);
		expect(view.text()).toBe("");
	});

	it("reports a friend's highlight", async () => {
		const onReport = vi.fn();
		view = await render(
			<ProfileHighlights highlights={[shared]} isOwn={false} onReport={onReport} />,
		);
		await click(view.getButton("Report"));
		expect(onReport).toHaveBeenCalledWith(shared);
	});
});

describe("ActivityFeed highlight items", () => {
	const item: FeedItem = {
		id: "e1",
		type: "highlight",
		isOwn: false,
		actor: { userId: "u2", name: "Ana", avatarUrl: null } as FeedItem["actor"],
		day: "2026-12-20",
		book: {
			title: "Morning Star",
			author: "Pierce Brown",
			catalogId: null,
			cover: null,
			rating: null,
		},
		highlight: { highlightId: "h1", snippet: "Break the chains.", note: null, isSpoiler: true },
	};

	it("shows a friend's shared highlight blurred, with a report for it", async () => {
		feed.items = [item];
		view = await render(<ActivityFeed />);
		expect(view.text()).toContain("Ana shared a highlight");
		expect(view.container.querySelector("[data-testid=spoiler-cover]")).not.toBeNull();
		await click(view.getButton("More"));
		await click(view.getButton("Report"));
		expect(view.container.querySelector("[data-testid=report]")?.textContent).toBe(
			"profile_highlight:h1",
		);
	});
});
