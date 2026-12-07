import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "@/test/render";

vi.mock("@/contexts/sync-context-value", () => ({ useSyncContext: () => ({ isLoggedIn: true }) }));
vi.mock("@/contexts/theme-context", () => ({ useTheme: () => ({ theme: "light" }) }));
vi.mock("@/hooks/use-is-foreground", () => ({ useIsForeground: () => true }));
vi.mock("@/pages/library/book-buddy-read", () => ({ useBookBuddyRead: () => ({ id: "br1" }) }));
vi.mock("@/services/social/cache", () => ({ useIsOnline: () => true }));
vi.mock("@/services/sync", () => ({ pushSync: vi.fn() }));
vi.mock("@/services/social/buddy-read-discussion", () => ({
	useDiscussion: () => ({ data: undefined }),
	useRefetchDiscussionAsYouRead: () => vi.fn(),
}));
vi.mock("@/components/social/discussion-sheets", () => ({
	DiscussionThreadSheet: () => null,
	PageCommentComposerSheet: ({ spot, onClose }: { spot: unknown; onClose: () => void }) =>
		spot ? (
			<button type="button" data-testid="composer-cancel" onClick={onClose}>
				Cancel
			</button>
		) : null,
}));

const { usePageDiscussion } = await import("../page-discussion");
type Discussion = ReturnType<typeof usePageDiscussion>;

describe("commenting on a spot of a page", () => {
	afterEach(() => {
		document.body.innerHTML = "";
	});

	it("lets taps through the hint, and marks the spot until the comment is dropped", async () => {
		let discussion: Discussion | null = null;
		function Host() {
			discussion = usePageDiscussion({
				book: { id: "b1" } as never,
				session: null,
				shownPages: [0],
			});
			return <>{discussion.ui}</>;
		}
		const view = await render(<Host />);
		const current = () => discussion as unknown as Discussion;
		await act(async () => current().header?.toggle());
		const hint = view.container.querySelector<HTMLElement>("[data-testid=page-comment-placing]");
		expect(hint?.className).not.toContain("pointer-events-auto");
		expect(hint?.closest(".pointer-events-auto")).toBeNull();
		expect(hint?.querySelector("button")?.className).toContain("pointer-events-auto");

		await act(async () => current().pins?.onPlace?.({ page: 0, x: 0.2, y: 0.3 }));
		expect(current().pins?.draft).toEqual({ page: 0, x: 0.2, y: 0.3 });
		expect(view.container.querySelector("[data-testid=page-comment-placing]")).toBeNull();

		await act(async () =>
			view.container.querySelector<HTMLElement>("[data-testid=composer-cancel]")?.click(),
		);
		expect(current().pins?.draft).toBeNull();
	});
});
