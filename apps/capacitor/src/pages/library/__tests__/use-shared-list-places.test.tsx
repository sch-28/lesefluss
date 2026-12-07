import type { ReceivedCollectionShare } from "@lesefluss/core";
import { useQuery } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CollectionEntry } from "../../../services/db/schema";
import { flush, render } from "../../../test/render";

const world = vi.hoisted(() => ({
	read: vi.fn(),
	addSharedEntryFromStorage: vi.fn(),
	toast: { success: vi.fn(), warning: vi.fn() },
	connections: [] as unknown[],
	fingerprint: vi.fn(async (_id: string) => "f".repeat(64)),
}));

vi.mock("../../../services/social/collection-shares", () => ({
	useHeldShareSnapshot: (share: { shareId: string } | null, enabled: boolean) =>
		useQuery({
			queryKey: ["snapshot", share?.shareId],
			queryFn: () => world.read(share?.shareId),
			enabled: enabled && !!share,
		}),
}));
vi.mock("../../../services/social/shared-list-storage", async (original) => ({
	...(await original<typeof import("../../../services/social/shared-list-storage")>()),
	addSharedEntryFromStorage: world.addSharedEntryFromStorage,
}));
vi.mock("../../../services/db/hooks/use-connectors", () => ({
	connectorHooks: { useConnections: () => ({ data: world.connections }) },
}));
vi.mock("../../../components/connectors/copy-access", () => ({ GetAccessSheet: () => null }));
vi.mock("../../../components/toast", () => ({ toast: world.toast }));
vi.mock("../../../services/sync", () => ({ scheduleSyncPush: vi.fn() }));
vi.mock("../../../services/connectors/storage-fingerprint", () => ({
	fingerprintStorageBook: world.fingerprint,
}));

const { useSharedListPlaces } = await import("../use-shared-list-places");

const ANNA = { userId: "user-anna", name: "Anna", handle: "anna", avatarUrl: null };
const share: ReceivedCollectionShare = {
	shareId: "s1",
	sender: ANNA,
	state: "accepted",
	copyCollectionId: "copy",
	updatedAt: 1,
	updateAvailable: false,
};
const entry = {
	id: "e1",
	title: "Fellowship",
	seriesIndex: 1,
	position: 0,
} as CollectionEntry;
const bound = {
	id: "0f0f0f0f",
	label: "Anna's comics",
	kind: "s3",
	connectedHere: true,
	sharedBy: ANNA.userId,
	sharedByConnectorId: "a1b2c3d4",
};

let places: ReturnType<typeof useSharedListPlaces> | null = null;
function Probe(props: { share: ReceivedCollectionShare | null; entries: CollectionEntry[] }) {
	places = useSharedListPlaces(props.share, props.entries);
	return null;
}

afterEach(() => {
	vi.clearAllMocks();
	world.connections = [];
	places = null;
});

describe("useSharedListPlaces", () => {
	it("reads nothing on an own collection or a copy without places to fill", async () => {
		await render(<Probe share={null} entries={[entry]} />);
		await render(<Probe share={share} entries={[]} />);
		await flush();
		expect(world.read).not.toHaveBeenCalled();
	});

	it("binds each named place, and Add from runs the add with the bound connection", async () => {
		world.connections = [bound];
		world.read.mockResolvedValue({
			entries: [
				{
					title: "Fellowship",
					number: 1,
					matchKey: null,
					storage: { connectorId: "a1b2c3d4", path: "c/1.cbz" },
				},
			],
		});
		world.addSharedEntryFromStorage.mockResolvedValue("book-1");
		await render(<Probe share={share} entries={[entry]} />);
		await flush();
		const place = places?.placeOf("e1");
		expect(place).toEqual({
			kind: "add",
			connectionId: "0f0f0f0f",
			label: "Anna's comics",
			path: "c/1.cbz",
		});
		if (place?.kind !== "add") throw new Error("no add");
		places?.add(entry, place);
		await flush();
		expect(world.addSharedEntryFromStorage).toHaveBeenCalledWith(
			expect.objectContaining({
				copyCollectionId: "copy",
				connectionId: "0f0f0f0f",
				path: "c/1.cbz",
			}),
		);
		expect(world.toast.success).toHaveBeenCalledWith("Added from Anna's comics.");
		// Reading the list together matches this book on the server only by its file's fingerprint (LESE-389).
		expect(world.fingerprint).toHaveBeenCalledWith("book-1");
	});

	it("needs access when the sender gave this account no connection", async () => {
		world.read.mockResolvedValue({
			entries: [
				{
					title: "Fellowship",
					number: 1,
					matchKey: null,
					storage: { connectorId: "a1b2c3d4", path: "c/1.cbz" },
				},
			],
		});
		await render(<Probe share={share} entries={[entry]} />);
		await flush();
		expect(places?.placeOf("e1")).toEqual({ kind: "needs-access" });
	});
});
