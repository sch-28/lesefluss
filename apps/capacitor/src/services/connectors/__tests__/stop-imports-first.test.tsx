import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../../test/render";

const steps = vi.hoisted(() => [] as string[]);

vi.mock("../../db/queries", () => ({
	queries: {
		tombstoneConnector: vi.fn(async () => steps.push("tombstone connection")),
		getSeriesList: vi.fn(async () => {
			steps.push("delete library");
			return [];
		}),
		getBooks: vi.fn(async () => []),
		deleteAllHighlights: vi.fn(async () => {}),
		deleteAllEntries: vi.fn(async () => {}),
		deleteAllWishlist: vi.fn(async () => {}),
	},
}));
vi.mock("../secrets", async (original) => ({
	...(await original<typeof import("../secrets")>()),
	deleteConnectorConfig: vi.fn(async () => steps.push("forget keys")),
}));
vi.mock("../../book-import", () => ({ removeBook: vi.fn() }));
vi.mock("../../sync", () => ({
	scheduleSyncPush: vi.fn(),
	wipeAllReadingStats: vi.fn(async () => steps.push("wipe stats")),
}));

const { trackImport } = await import("../running-imports");
const { removeConnection } = await import("../connections");
const { dangerZoneHooks } = await import("../../db/hooks/use-danger-zone");

/** An import of `connectorId` that, once stopped, takes one more tick to finish its file. */
function runningImport(connectorId: string) {
	const run = trackImport(
		connectorId,
		undefined,
		(signal) =>
			new Promise<void>((resolve) => {
				signal.addEventListener("abort", () =>
					setTimeout(() => {
						steps.push(`import ${connectorId} settled`);
						resolve();
					}),
				);
			}),
	);
	return run;
}

describe("the actions that end a library stop a running folder import first (LESE-406)", () => {
	it("removing a connection waits out its import before it forgets the connection", async () => {
		steps.length = 0;
		const run = runningImport("nas");
		await removeConnection("nas");
		await run;
		expect(steps).toEqual(["import nas settled", "forget keys", "tombstone connection"]);
	});

	it.each([
		["Delete library", "useDeleteLibrary", "delete library"],
		["Delete everything", "useDeleteEverything", "wipe stats"],
	] as const)("%s waits out every import before the first deletion", async (_, hook, firstDeletion) => {
		steps.length = 0;
		const run = runningImport("s3");
		let mutate: (() => Promise<void>) | undefined;
		function Probe() {
			const mutation = dangerZoneHooks[hook]();
			mutate = () => mutation.mutateAsync();
			return null;
		}
		await render(<Probe />);
		await act(async () => {
			await mutate?.();
		});
		await run;
		expect(steps.slice(0, 2)).toEqual(["import s3 settled", firstDeletion]);
	});
});
