import type React from "react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Book, Highlight } from "../../../services/db/schema";
import type { ShareCardData } from "../../../services/share-card/render";
import { click, flush, type Rendered, render } from "../../../test/render";

const state = vi.hoisted(() => ({
	isLoggedIn: true,
	handle: "jan" as string | null,
	isOnline: true,
	syncHighlights: true,
	book: null as unknown as Book,
	render: vi.fn(),
	shareImage: vi.fn(),
	shareText: vi.fn(),
	shareMutate: vi.fn(),
	unshareMutate: vi.fn(),
	suspended: false,
	shares: [] as { highlightId: string; includeNote: boolean; isSpoiler: boolean }[],
}));

vi.mock("../use-share-handle", () => ({ useShareHandle: () => null }));
vi.mock("../../../services/share-card/render", () => ({ renderShareCard: state.render }));
vi.mock("../../../services/share-card/share", () => ({
	shareCardImage: state.shareImage,
	shareText: state.shareText,
}));
vi.mock("../../toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../../../contexts/sync-context-value", () => ({
	useSyncContext: () => ({ isLoggedIn: state.isLoggedIn, syncNow: vi.fn() }),
}));
vi.mock("../../../services/social/cache", () => ({ useIsOnline: () => state.isOnline }));
vi.mock("../../../services/social/profile", () => ({
	useOwnSocialProfile: () => ({ data: { handle: state.handle }, isPending: false }),
}));
vi.mock("../../../services/social/profile-highlights", () => ({
	highlightShareErrorMessage: () => "You can share at most 20 highlights per book.",
	useOwnHighlightShares: () => ({
		data: { shares: state.shares, sharingSuspended: state.suspended },
		isPending: false,
	}),
	useShareProfileHighlight: () => ({ mutate: state.shareMutate, isPending: false }),
	useUnshareProfileHighlight: () => ({ mutate: state.unshareMutate, isPending: false }),
}));
vi.mock("../../../services/highlight-text", () => ({
	resolveHighlightText: async (h: Highlight) => h.text,
}));
vi.mock("../../../services/db/hooks", () => ({
	queryHooks: {
		useBook: () => ({ data: state.book }),
		useSeries: () => ({ data: null }),
		useBookCover: () => ({ data: null }),
		useSettings: () => ({ data: { syncHighlights: state.syncHighlights } }),
	},
}));
vi.mock("@lesefluss/ui/drawer", () => {
	const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return {
		Drawer: (p: {
			open: boolean;
			children: React.ReactNode;
			onAnimationEnd?: (open: boolean) => void;
		}) => {
			useEffect(() => {
				if (!p.open) p.onAnimationEnd?.(false);
			}, [p.open, p.onAnimationEnd]);
			return p.open ? <div data-testid="sheet">{p.children}</div> : null;
		},
		DrawerContent: Pass,
		DrawerTitle: Pass,
		DrawerDescription: Pass,
		DrawerFooter: Pass,
	};
});

const { HighlightShareSheet, friendsShareBlockReason } = await import("../highlight-share-sheet");

const highlight = (over: Partial<Highlight> = {}): Highlight =>
	({
		id: "h1",
		bookId: "b1",
		startWord: 0,
		startCharInWord: 0,
		endWord: 3,
		endCharInWord: 0,
		color: "yellow",
		note: null,
		text: "Break the chains.",
		createdAt: 1,
		updatedAt: 1,
		...over,
	}) as Highlight;

const onClose = vi.fn();
let view: Rendered | undefined;

beforeEach(() => {
	state.isLoggedIn = true;
	state.handle = "jan";
	state.isOnline = true;
	state.syncHighlights = true;
	state.shares = [];
	state.suspended = false;
	state.unshareMutate.mockReset();
	state.book = {
		id: "b1",
		title: "Morning Star",
		author: "Pierce Brown",
		seriesId: null,
		chapterIndex: null,
		size: 1000,
		deleted: false,
	} as unknown as Book;
	state.render.mockReset().mockResolvedValue(new Blob(["png"], { type: "image/png" }));
	state.shareImage.mockReset().mockResolvedValue("shared");
	state.shareText.mockReset().mockResolvedValue("shared");
	state.shareMutate.mockReset();
	onClose.mockReset();
	URL.createObjectURL = vi.fn(() => "blob:card");
	URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
	view?.unmount();
	view = undefined;
});

async function open(h = highlight()) {
	view = await render(<HighlightShareSheet highlight={h} onClose={onClose} />);
	await flush();
	return view;
}

const lastCard = () =>
	state.render.mock.calls.at(-1)?.[0] as Extract<ShareCardData, { kind: "quote" }>;
const switches = (v: Rendered) => [...v.container.querySelectorAll<HTMLElement>("[role=switch]")];

describe("HighlightShareSheet", () => {
	it("draws a quote card without a handle, and offers no note switch without a note", async () => {
		const v = await open();
		expect(lastCard()).toMatchObject({ kind: "quote", quote: "Break the chains.", note: null });
		expect(v.text()).not.toContain("Include my note");
		await click(v.getButton("Share as image"));
		expect(state.shareImage).toHaveBeenCalled();
	});

	it("keeps the note off the card until it is switched on", async () => {
		const v = await open(highlight({ note: "Darrow!" }));
		expect(lastCard().note).toBeNull();
		const [noteSwitch] = switches(v);
		expect(noteSwitch.getAttribute("aria-checked")).toBe("false");
		await click(noteSwitch);
		expect(lastCard().note).toBe("Darrow!");
	});

	it("offers only text for a highlight too long for an image", async () => {
		const v = await open(highlight({ text: "word ".repeat(80) }));
		expect(v.container.querySelector("[data-testid=share-card-empty]")?.textContent).toContain(
			"too long for an image",
		);
		expect(v.getButton("Share as image").disabled).toBe(true);
		await click(v.getButton("Share as text"));
		expect(state.shareText).toHaveBeenCalledWith(expect.stringContaining("— Morning Star"));
	});

	it("keeps the friends step open with the error when the share is refused", async () => {
		state.shareMutate.mockImplementation((_input, opts: { onError: (e: Error) => void }) =>
			opts.onError(new Error("book_limit")),
		);
		const v = await open();
		await click(v.getButton("Share with friends"));
		expect(v.text()).toContain("Only friends can see it.");
		const [spoiler] = switches(v);
		expect(spoiler.getAttribute("aria-checked")).toBe("false");
		await click(v.getButton("Share with friends"));
		expect(state.shareMutate).toHaveBeenCalledWith(
			expect.objectContaining({ includeNote: false, isSpoiler: false }),
			expect.anything(),
		);
		expect(v.container.querySelector("[role=alert]")?.textContent).toContain("at most 20");
		expect(onClose).not.toHaveBeenCalled();
		expect(v.text()).toContain("Only friends can see it.");
	});

	it("disables the friends share with the reason when signed out", async () => {
		state.isLoggedIn = false;
		const v = await open();
		await click(v.getButton("Share with friends"));
		expect(v.getButton("Share with friends").disabled).toBe(true);
		expect(v.text()).toContain("Sign in to share highlights");
	});

	it("shows an existing share as Shared with Save changes and Unshare", async () => {
		state.shares = [{ highlightId: "h1", includeNote: false, isSpoiler: true }];
		const v = await open();
		await click(v.getButton("Edit friends share"));
		expect(v.getButton("Save changes").disabled).toBe(true);
		expect(v.getButton("Unshare").disabled).toBe(false);
	});

	it("saves changed options on an existing share without a fresh sync", async () => {
		state.shares = [{ highlightId: "h1", includeNote: false, isSpoiler: true }];
		state.shareMutate.mockImplementation((_input, opts: { onSuccess: () => void }) =>
			opts.onSuccess(),
		);
		const v = await open();
		await click(v.getButton("Edit friends share"));
		const [spoiler] = switches(v);
		await click(spoiler);
		expect(v.getButton("Save changes").disabled).toBe(false);
		await click(v.getButton("Save changes"));
		expect(state.shareMutate).toHaveBeenCalledWith(
			expect.objectContaining({ isSpoiler: false, isShared: true }),
			expect.anything(),
		);
	});

	it("unshares from the Shared state", async () => {
		state.shares = [{ highlightId: "h1", includeNote: false, isSpoiler: false }];
		state.unshareMutate.mockImplementation((_id, opts: { onSuccess: () => void }) =>
			opts.onSuccess(),
		);
		const v = await open();
		await click(v.getButton("Edit friends share"));
		await click(v.getButton("Unshare"));
		expect(state.unshareMutate).toHaveBeenCalledWith("h1", expect.anything());
	});

	it("disables the friends share while sharing is suspended", async () => {
		state.suspended = true;
		const v = await open();
		await click(v.getButton("Share with friends"));
		expect(v.getButton("Share with friends").disabled).toBe(true);
		expect(v.text()).toContain("Sharing is suspended");
	});
});

describe("friendsShareBlockReason", () => {
	const ok = {
		isLoggedIn: true,
		hasHandle: true,
		isSuspended: false,
		isHighlightSyncOn: true,
		isBookSynced: true,
		isOnline: true,
		isOverCap: false,
		hasText: true,
	};

	it("lets a synced highlight through and names each blocker", () => {
		expect(friendsShareBlockReason(ok)).toBeNull();
		expect(friendsShareBlockReason({ ...ok, hasHandle: false })).toContain("handle");
		expect(friendsShareBlockReason({ ...ok, isBookSynced: false })).toContain(
			"stays on this device",
		);
		expect(friendsShareBlockReason({ ...ok, isHighlightSyncOn: false })).toContain(
			"highlight sync",
		);
		expect(friendsShareBlockReason({ ...ok, isOnline: false })).toContain("offline");
		expect(friendsShareBlockReason({ ...ok, isSuspended: true })).toContain("suspended");
		expect(friendsShareBlockReason({ ...ok, hasText: false })).toContain("no text");
		expect(friendsShareBlockReason({ ...ok, isOverCap: true })).toContain("300 characters");
	});
});
