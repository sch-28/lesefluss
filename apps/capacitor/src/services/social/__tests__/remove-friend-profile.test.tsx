import { expect, test, vi } from "vitest";
import { click, flush, render } from "@/test/render";
import { socialKeys } from "../../db/hooks/query-keys";

vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: async () => Response.json({}),
}));

const { useRemoveFriend } = await import("../friends");

function Remove() {
	const remove = useRemoveFriend();
	return (
		<button type="button" onClick={() => remove.mutate("u1")}>
			Remove
		</button>
	);
}

test("removing a friend asks for their open profile again (LESE-432.10)", async () => {
	const key = socialKeys.profileView("u1", false);
	const view = await render(<Remove />);
	view.queryClient.setQueryData(key, { relation: "friend" });
	await click(view.getButton("Remove"));
	await flush();
	expect(view.queryClient.getQueryState(key)?.isInvalidated).toBe(true);
	view.unmount();
});
