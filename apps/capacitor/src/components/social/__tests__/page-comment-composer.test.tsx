import type React from "react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

vi.mock("@lesefluss/ui/drawer", async () => {
	const { drawerModule } = await import("../../../test/overlay-mocks");
	const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return { ...drawerModule, DrawerFooter: Pass };
});
vi.mock("@tanstack/react-router", () => ({ Link: () => null }));
vi.mock("@/services/social/cache", () => ({ useIsOnline: () => true }));
vi.mock("@/services/social/buddy-read-discussion", () => ({
	discussionFailureMessage: () => "error",
	usePostComment: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/components/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { PageCommentComposerSheet } = await import("../discussion-sheets");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("the page comment composer", () => {
	it("can be dropped with a Cancel button", async () => {
		const onClose = vi.fn();
		view = await render(
			<PageCommentComposerSheet
				buddyReadId="br1"
				spot={{ page: 0, x: 0.5, y: 0.5 }}
				onClose={onClose}
			/>,
		);
		await act(async () => view?.getButton("Cancel").click());
		expect(onClose).toHaveBeenCalledOnce();
	});
});
