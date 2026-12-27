import type React from "react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Book, Highlight } from "../../../services/db/schema";
import type { ShareCardData } from "../../../services/share-card/render";
import { click, flush, type Rendered, render } from "../../../test/render";

const state = vi.hoisted(() => ({
	isLoggedIn: true,
	handle: "jan" as string | null,
	visibility: "friends",
	showHighlights: true,
	feedEnabled: true,
	profileFailed: false,
	refetchProfile: vi.fn(),
	isOnline: true,
	syncHighlights: true,
	book: null as unknown as Book,
	render: vi.fn(),
	shareImage: vi.fn(),
	shareText: vi.fn(),
	shareMutate: vi.fn(),
	unshareMutate: vi.fn(),
	suspended: false,
	serverSharing: true as boolean | null | undefined,
	sharesFailed: false,
	shares: [] as { highlightId: string; includeNote: boolean; isSpoiler: boolean }[],
	navigate: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => state.navigate }));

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
	useOwnSocialProfile: () =>
		state.profileFailed
			? { data: undefined, isPending: false, isError: true, refetch: state.refetchProfile }
			: {
					data: {
						handle: state.handle,
						visibility: state.visibility,
						showHighlights: state.showHighlights,
						feedEnabled: state.feedEnabled,
					},
					isPending: false,
					isError: false,
				},
}));
vi.mock("../../../services/social/profile-highlights", () => ({
	highlightShareErrorMessage: () => "You can share at most 20 highlights per book.",
	useServerSharesHighlights: () => state.serverSharing,
	useOwnHighlightShares: () =>
		state.sharesFailed
			? { data: undefined, isPending: false, isError: true }
			: {
					data: { shares: state.shares, sharingSuspended: state.suspended },
					isPending: false,
					isError: false,
				},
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

const { toast } = await import("../../toast");
const { HighlightShareSheet, friendsShareBlockReason, friendsShareFix } = await import(
	"../highlight-share-sheet"
);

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
	state.visibility = "friends";
	state.showHighlights = true;
	state.feedEnabled = true;
	state.profileFailed = false;
	state.refetchProfile.mockReset();
	state.isOnline = true;
	state.syncHighlights = true;
	state.shares = [];
	state.suspended = false;
	state.serverSharing = true;
	state.sharesFailed = false;
	state.unshareMutate.mockReset();
	state.navigate.mockReset();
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

	it("offers only text, as the primary action, for a highlight too long for an image", async () => {
		const v = await open(highlight({ text: "word ".repeat(80) }));
		expect(v.container.querySelector("[data-testid=share-card-empty]")?.textContent).toContain(
			"too long for an image",
		);
		expect(v.queryButton("Share as image")).toBeNull();
		expect(v.queryButton("Square")).toBeNull();
		expect(v.getButton("Share as text").dataset.variant).toBe("default");
		await click(v.getButton("Share as text"));
		expect(state.shareText).toHaveBeenCalledWith(expect.stringContaining("— Morning Star"));
	});

	it("offers no friends share for a highlight too long for one, and says why (LESE-118.3, LESE-421.2)", async () => {
		const v = await open(highlight({ text: "word ".repeat(80) }));
		expect(v.getButton("Share with friends").disabled).toBe(true);
		expect(v.container.querySelector("[data-testid=share-card-empty]")?.textContent).toContain(
			"or a friends share (300 characters at most)",
		);
	});

	it("shares in the buddy read once the sheet has closed, when the book is in one (LESE-118.3)", async () => {
		const onBuddyRead = vi.fn(() => expect(onClose).toHaveBeenCalled());
		view = await render(
			<HighlightShareSheet highlight={highlight()} onClose={onClose} onBuddyRead={onBuddyRead} />,
		);
		await flush();
		await click(view.getButton("Share in buddy read"));
		expect(onBuddyRead).toHaveBeenCalledOnce();
	});

	it("offers no buddy read share outside a buddy read", async () => {
		const v = await open();
		expect(v.queryButton("Share in buddy read")).toBeNull();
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

	it("says a private profile hides the highlight and leads to the visibility setting (LESE-432.3)", async () => {
		state.visibility = "private";
		state.shareMutate.mockImplementation((_input, opts: { onSuccess: () => void }) =>
			opts.onSuccess(),
		);
		const v = await open();
		await click(v.getButton("Share with friends"));
		expect(v.text()).toContain("Your profile is private, so friends can't see this highlight.");
		expect(v.text()).not.toContain("in your friends' feeds");
		await click(v.getButton("Share with friends"));
		expect(toast.success).toHaveBeenLastCalledWith(
			"Shared, but hidden while your profile is private",
		);
		await v.unmount();
		const again = await open();
		await click(again.getButton("Share with friends"));
		await click(again.getButton("Change who sees it"));
		expect(state.navigate).toHaveBeenCalledWith({ to: "/tabs/settings/social/visibility" });
	});

	it("says what friends get when only the highlights section or the feed is off (LESE-432.3)", async () => {
		state.feedEnabled = false;
		const v = await open();
		await click(v.getButton("Share with friends"));
		expect(v.text()).toContain("Shown on your profile. Only friends can see it.");
		expect(v.queryButton("Change who sees it")).toBeNull();
		await v.unmount();
		state.showHighlights = false;
		const again = await open();
		await click(again.getButton("Share with friends"));
		expect(again.text()).toContain("Shared highlights are switched off on your profile");
		expect(again.getButton("Change who sees it").disabled).toBe(false);
	});

	it("leads a signed-out reader to sign in, with the options off", async () => {
		state.isLoggedIn = false;
		const v = await open(highlight({ note: "Darrow!" }));
		await click(v.getButton("Share with friends"));
		const reason = v.container.querySelector("[data-testid=friends-share-blocked]");
		expect(reason?.textContent).toContain("Sign in to share highlights");
		expect(reason?.compareDocumentPosition(switches(v)[0])).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
		expect(switches(v).map((s) => s.hasAttribute("disabled"))).toEqual([true, true]);
		expect(v.queryButton("Share with friends")).toBeNull();
		await click(v.getButton("Sign in"));
		expect(state.navigate).toHaveBeenCalledWith({ to: "/tabs/settings/sync" });
		expect(onClose).toHaveBeenCalled();
	});

	it("leads a reader without a handle to pick one", async () => {
		state.handle = null;
		const v = await open();
		await click(v.getButton("Share with friends"));
		expect(v.text()).toContain("Pick a handle in Social first");
		expect(switches(v)[0].hasAttribute("disabled")).toBe(true);
		await click(v.getButton("Pick a handle"));
		expect(state.navigate).toHaveBeenCalledWith({ to: "/tabs/social" });
	});

	it("offers a retry, not a handle pick, when the own profile failed to load (LESE-421.2)", async () => {
		state.profileFailed = true;
		const v = await open();
		await click(v.getButton("Share with friends"));
		expect(v.text()).toContain("Couldn't load your profile");
		expect(v.text()).not.toContain("Pick a handle");
		await click(v.getButton("Try again"));
		expect(state.refetchProfile).toHaveBeenCalledOnce();
		expect(state.navigate).not.toHaveBeenCalled();
		expect(onClose).not.toHaveBeenCalled();
	});

	it("shows an existing share as Shared with Save changes and Unshare", async () => {
		state.shares = [{ highlightId: "h1", includeNote: false, isSpoiler: true }];
		const v = await open();
		await click(v.getButton("Edit friends share"));
		expect(v.getButton("Save changes").disabled).toBe(true);
		expect(v.getButton("Unshare").disabled).toBe(false);
		expect(v.text()).toContain("Shown on your profile. Only friends can see it.");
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
		expect(switches(v)[0].hasAttribute("disabled")).toBe(true);
	});

	it("does not read a failed share lookup as not shared", async () => {
		state.sharesFailed = true;
		const v = await open();
		await click(v.getButton("Share with friends"));
		expect(v.getButton("Share with friends").disabled).toBe(true);
		expect(v.text()).toContain("Couldn't check whether this highlight is shared");
	});

	it("says a server without highlight sharing can't share, and offers no handle step", async () => {
		state.serverSharing = false;
		state.handle = null;
		const v = await open();
		await click(v.getButton("Share with friends"));
		expect(v.text()).toContain("isn't available on this server");
		expect(v.queryButton("Pick a handle")).toBeNull();
	});
});

describe("friendsShareBlockReason", () => {
	const ok = {
		isLoggedIn: true,
		isProfileFailed: false,
		hasHandle: true,
		isSuspended: false,
		isHighlightSyncOn: true,
		isBookSynced: true,
		isOnline: true,
		isOverCap: false,
		hasText: true,
		isServerSharing: true,
		isShareStateUnknown: false,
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

	// Signing in would not help a highlight that can't be shared anyway (LESE-118.3).
	it("names the highlight's own block before any account step, and offers no fix then", () => {
		const signedOut = { ...ok, isLoggedIn: false, hasHandle: false };
		expect(friendsShareBlockReason({ ...signedOut, isOverCap: true })).toContain("300 characters");
		expect(friendsShareBlockReason({ ...signedOut, hasText: false })).toContain("no text");
		expect(friendsShareBlockReason({ ...signedOut, isBookSynced: false })).toContain(
			"stays on this device",
		);
		expect(friendsShareFix({ ...signedOut, isOverCap: true })).toBeNull();
		expect(friendsShareFix(signedOut)).toBe("sign_in");
		expect(friendsShareFix({ ...ok, hasHandle: false })).toBe("pick_handle");
		expect(friendsShareFix({ ...ok, hasHandle: false, isProfileFailed: true })).toBe(
			"retry_profile",
		);
	});
});
