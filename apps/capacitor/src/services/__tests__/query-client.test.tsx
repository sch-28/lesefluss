import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../test/render";
import { isFirstLoad } from "../query-client";

/** The library's shape: a spinner while a query loads, and readers of the same query below it. */
async function renderSpinnerScreen(
	gate: (query: UseQueryResult) => boolean,
	until: (calls: number) => boolean,
) {
	const queryFn = vi.fn(async (): Promise<string> => {
		throw new Error("Couldn't read row 0 column -1");
	});
	const options = { queryKey: ["probe"], queryFn };
	const Reader = () => {
		useQuery(options);
		return null;
	};
	const Screen = () => {
		const query = useQuery(options);
		return gate(query) ? <span>loading</span> : <Reader />;
	};
	const view = await render(<Screen />);
	// Waits on the calls, not the clock: under load 100 ms may not hold the retry (LESE-336).
	await act(() => vi.waitFor(() => expect(until(queryFn.mock.calls.length)).toBe(true)));
	await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
	view.unmount();
	return queryFn;
}

describe("isFirstLoad", () => {
	it("keeps a spinner screen over a failing query from refetching in a loop", async () => {
		const queryFn = await renderSpinnerScreen(isFirstLoad, (calls) => calls >= 2);
		// The first fetch, then the one retry the mounting reader asks for.
		expect(queryFn).toHaveBeenCalledTimes(2);
	});

	it("is needed: gating on isPending refetches on every remount", async () => {
		const queryFn = await renderSpinnerScreen(
			(query) => query.isPending,
			(calls) => calls > 5,
		);
		expect(queryFn.mock.calls.length).toBeGreaterThan(5);
	});
});
