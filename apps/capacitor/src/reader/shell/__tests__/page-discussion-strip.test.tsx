import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "@/test/render";

const state = vi.hoisted(() => ({
	useDiscussion: vi.fn((_id: string | null, _options: { shownThroughPage?: number }) => ({
		data: undefined,
	})),
	refetch: vi.fn(),
}));
vi.mock("@/contexts/sync-context-value", () => ({ useSyncContext: () => ({ isLoggedIn: true }) }));
vi.mock("@/contexts/theme-context", () => ({ useTheme: () => ({ theme: "light" }) }));
vi.mock("@/hooks/use-is-foreground", () => ({ useIsForeground: () => true }));
vi.mock("@/pages/library/book-buddy-read", () => ({ useBookBuddyRead: () => ({ id: "br1" }) }));
vi.mock("@/services/social/cache", () => ({ useIsOnline: () => true }));
vi.mock("@/services/sync", () => ({ pushSync: vi.fn() }));
vi.mock("@/services/social/buddy-read-discussion", () => ({
	useDiscussion: state.useDiscussion,
	useRefetchDiscussionAsYouRead: () => state.refetch,
}));
vi.mock("@/components/social/discussion-sheets", () => ({
	DiscussionThreadSheet: () => null,
	PageCommentComposerSheet: () => null,
}));

const { usePageDiscussion } = await import("../page-discussion");
type Discussion = ReturnType<typeof usePageDiscussion>;

describe("a page discussion in the scroll strip", () => {
	afterEach(() => {
		document.body.innerHTML = "";
	});

	it("counts every page the strip has on screen as reached, and only the shown pages once it is gone", async () => {
		let written: ((word: number) => void) | null = null;
		const session = {
			onWritten: (listener: (word: number) => void) => {
				written = listener;
				return () => {};
			},
		};
		let discussion: Discussion | null = null;
		function Host() {
			discussion = usePageDiscussion({
				book: { id: "b1" } as never,
				session,
				shownPages: [2],
			});
			return null;
		}
		await render(<Host />);
		const lastThrough = () => state.useDiscussion.mock.calls.at(-1)?.[1].shownThroughPage;
		expect(lastThrough()).toBe(2);

		await act(async () => (discussion as Discussion | null)?.pins?.onShownPages?.([2, 3, 4]));
		expect(lastThrough()).toBe(4);
		(written as ((word: number) => void) | null)?.(2100);
		expect(state.refetch).toHaveBeenLastCalledWith(4000);

		await act(async () => (discussion as Discussion | null)?.pins?.onShownPages?.([]));
		expect(lastThrough()).toBe(2);
	});
});
