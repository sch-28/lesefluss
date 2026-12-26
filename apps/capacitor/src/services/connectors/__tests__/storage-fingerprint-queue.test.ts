import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	native: true,
	connection: "wifi" as "wifi" | "cellular" | "none",
	appActive: true,
	waiting: [] as string[],
	prefs: new Map<string, string>(),
	read: [] as string[],
	reading: 0,
	mostAtOnce: 0,
	failWith: new Map<string, string>(),
	connectorOf: new Map<string, string>(),
	events: [] as string[],
	appListener: null as ((s: { isActive: boolean }) => void) | null,
	networkListener: null as ((s: { connectionType: string }) => void) | null,
	linked: 0,
	onRead: null as ((id: string) => void) | null,
}));

vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => world.native } }));
vi.mock("@capacitor/app", () => ({
	App: {
		getState: async () => ({ isActive: world.appActive }),
		addListener: async (_: string, fn: (s: { isActive: boolean }) => void) => {
			world.appListener = fn;
			return { remove: async () => {} };
		},
	},
}));
vi.mock("@capacitor/network", () => ({
	Network: {
		getStatus: async () => ({ connectionType: world.connection }),
		addListener: async (_: string, fn: (s: { connectionType: string }) => void) => {
			world.networkListener = fn;
			return { remove: async () => {} };
		},
	},
}));
vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: async ({ key }: { key: string }) => ({ value: world.prefs.get(key) ?? null }),
		set: async ({ key, value }: { key: string; value: string }) => {
			world.prefs.set(key, value);
		},
	},
}));
vi.mock("../../db/queries/page-books", () => ({
	listUnfingerprintedStorageBooks: async () =>
		world.waiting.map((id) => ({ id, connectorId: world.connectorOf.get(id) ?? "nas" })),
}));
vi.mock("../storage-fingerprint", () => ({
	readStorageFingerprint: async (id: string) => {
		world.reading++;
		world.mostAtOnce = Math.max(world.mostAtOnce, world.reading);
		world.read.push(id);
		world.events.push(`read ${id}`);
		world.onRead?.(id);
		await new Promise((resolve) => setTimeout(resolve, 1));
		world.reading--;
		const code = world.failWith.get(id);
		if (code) throw new Error(code);
		world.waiting = world.waiting.filter((w) => w !== id);
		return "f".repeat(64);
	},
}));
vi.mock("../../sync", () => ({
	pushSync: async () => {
		world.events.push("push");
	},
}));
vi.mock("../../query-client", () => ({ queryClient: { invalidateQueries: async () => {} } }));
vi.mock("../../social/collection-shares", () => ({
	scheduleSharedCopyLinks: () => {
		world.linked++;
	},
}));
vi.mock("../../../utils/log", () => ({ log: { warn: () => {} } }));

const queue = await import("../storage-fingerprint-queue");

const books = (n: number) => Array.from({ length: n }, (_, i) => `b${i + 1}`);
const settled = () => queue._fingerprintQueueSettledForTests();
/** The app closed and opened again: memory gone, what Preferences kept stays. */
const restart = () => queue._resetFingerprintQueueForTests();

beforeEach(() => {
	restart();
	Object.assign(world, {
		native: true,
		connection: "wifi",
		appActive: true,
		waiting: [],
		read: [],
		reading: 0,
		mostAtOnce: 0,
		events: [],
		linked: 0,
		onRead: null,
	});
	world.prefs.clear();
	world.failWith.clear();
	world.connectorOf.clear();
});

describe("fingerprinting the storage library in the background (LESE-418)", () => {
	it("reads every waiting book on Wi-Fi, two at once, and sends once per batch of ten", async () => {
		world.waiting = books(12);
		queue.startFingerprintQueue();
		await settled();
		expect(world.read.sort()).toEqual(books(12).sort());
		expect(world.mostAtOnce).toBe(2);
		expect(world.events.filter((e) => e === "push")).toHaveLength(2);
		expect(world.events.at(-1)).toBe("push");
		// Once per pass, not per batch: each link run reads every received list with gaps.
		await vi.waitFor(() => expect(world.linked).toBe(1));
	});

	it("reads the books a list was shared with first", async () => {
		world.waiting = books(6);
		await queue.prioritiseFingerprints(["b5", "b6"]);
		queue.startFingerprintQueue();
		await settled();
		expect(world.read.slice(0, 2).sort()).toEqual(["b5", "b6"]);
	});

	it("reads nothing on mobile data, and starts once Wi-Fi is back", async () => {
		world.connection = "cellular";
		world.waiting = books(3);
		queue.startFingerprintQueue();
		await settled();
		expect(world.read).toEqual([]);
		world.connection = "wifi";
		world.networkListener?.({ connectionType: "wifi" });
		await settled();
		expect(world.read.sort()).toEqual(books(3));
	});

	it("reads nothing while the app is in the background", async () => {
		world.waiting = books(2);
		world.appActive = false;
		queue.startFingerprintQueue();
		await settled();
		expect(world.read).toEqual([]);
		world.appActive = true;
		world.appListener?.({ isActive: true });
		await settled();
		expect(world.read.sort()).toEqual(books(2));
	});

	it("waits while the reader streams a book, and goes on once it is left", async () => {
		world.waiting = books(2);
		const release = queue.holdFingerprintQueue();
		queue.startFingerprintQueue();
		await settled();
		expect(world.read).toEqual([]);
		release();
		await settled();
		expect(world.read.sort()).toEqual(books(2));
	});

	it("stops taking new books once the reader opens a streamed one mid-pass", async () => {
		world.waiting = books(4);
		let release = () => {};
		world.onRead = (id) => {
			if (id === "b1") release = queue.holdFingerprintQueue();
		};
		queue.startFingerprintQueue();
		await settled();
		expect(world.read.sort()).toEqual(["b1", "b2"]);
		release();
		await settled();
		expect(world.read.sort()).toEqual(books(4));
	});

	it("does not count a read cut off by leaving the app against the book", async () => {
		world.waiting = ["flaky"];
		world.failWith.set("flaky", "SOURCE_BAD_ANSWER");
		world.onRead = () => {
			world.appActive = false;
			world.appListener?.({ isActive: false });
		};
		queue.startFingerprintQueue();
		await settled();
		expect(JSON.parse(world.prefs.get("storage-fingerprint-queue") ?? "{}").failed ?? {}).toEqual(
			{},
		);
	});

	it("resumes after a restart with what is left; a book already read is not read again", async () => {
		world.connection = "cellular";
		world.waiting = books(3);
		queue.startFingerprintQueue();
		await queue.prioritiseFingerprints(["b3"]);
		await settled();
		restart();
		world.connection = "wifi";
		// b1 got its fingerprint meanwhile, from a full read in the reader.
		world.waiting = ["b2", "b3"];
		queue.startFingerprintQueue();
		await settled();
		expect(world.read).toEqual(["b3", "b2"]);
	});

	it("marks a file it can't read and goes on; another try only up to the cap", async () => {
		world.waiting = ["gone", "flaky", "fine"];
		world.failWith.set("gone", "FINGERPRINT_OTHER_FILE");
		world.failWith.set("flaky", "SOURCE_BAD_ANSWER");
		queue.startFingerprintQueue();
		await settled();
		expect(world.read.sort()).toEqual(["fine", "flaky", "gone"]);
		for (let i = 0; i < queue.MAX_FINGERPRINT_ATTEMPTS + 2; i++) {
			restart();
			queue.startFingerprintQueue();
			await settled();
		}
		expect(world.read.filter((id) => id === "gone")).toHaveLength(1);
		expect(world.read.filter((id) => id === "flaky")).toHaveLength(queue.MAX_FINGERPRINT_ATTEMPTS);
	});

	it("tries a marked book again once its mark is a week old", async () => {
		world.waiting = ["gone"];
		world.failWith.set("gone", "SOURCE_NOT_FOUND");
		queue.startFingerprintQueue();
		await settled();
		restart();
		queue.startFingerprintQueue();
		await settled();
		expect(world.read).toEqual(["gone"]);
		const now = Date.now();
		const later = vi.spyOn(Date, "now").mockReturnValue(now + queue.FINGERPRINT_MARK_MS);
		try {
			world.failWith.clear();
			restart();
			queue.startFingerprintQueue();
			await settled();
		} finally {
			later.mockRestore();
		}
		expect(world.read).toEqual(["gone", "gone"]);
		expect(world.waiting).toEqual([]);
	});

	it("reads a list shared while a pass runs next, not after the library", async () => {
		world.waiting = books(8);
		world.onRead = (id) => {
			if (id === "b1") void queue.prioritiseFingerprints(["b8"]);
		};
		queue.startFingerprintQueue();
		await settled();
		expect(world.read.indexOf("b8")).toBeLessThan(4);
	});

	it("never marks a book while its connection is down, and skips the rest of that connection", async () => {
		world.waiting = ["n1", "n2", "n3", "n4", "d1"];
		world.connectorOf.set("d1", "drive");
		for (const id of ["n1", "n2", "n3", "n4"]) world.failWith.set(id, "SOURCE_UNREACHABLE");
		for (let i = 0; i < queue.MAX_FINGERPRINT_ATTEMPTS + 1; i++) {
			restart();
			queue.startFingerprintQueue();
			await settled();
		}
		expect(world.read).not.toContain("n4");
		expect(world.read).toContain("d1");
		world.failWith.clear();
		restart();
		queue.startFingerprintQueue();
		await settled();
		expect(world.waiting).toEqual([]);
	});

	it("keeps a marked book marked when it is only put first again", async () => {
		world.waiting = ["gone"];
		world.failWith.set("gone", "SOURCE_NOT_FOUND");
		queue.startFingerprintQueue();
		await settled();
		await queue.prioritiseFingerprints(["gone"], { retry: false });
		await settled();
		expect(world.read).toEqual(["gone"]);
		expect(await queue.fingerprintsGivenUp(["gone", "other"])).toEqual(["gone"]);
	});

	it("gives a marked book another try once a list is shared with it again", async () => {
		world.waiting = ["gone"];
		world.failWith.set("gone", "SOURCE_NOT_FOUND");
		queue.startFingerprintQueue();
		await settled();
		world.failWith.clear();
		await queue.prioritiseFingerprints(["gone"]);
		await settled();
		expect(world.read).toEqual(["gone", "gone"]);
		expect(world.waiting).toEqual([]);
	});

	it("in the browser reads only the books a list was shared with", async () => {
		world.native = false;
		world.waiting = books(3);
		queue.startFingerprintQueue();
		await settled();
		expect(world.read).toEqual([]);
		await queue.prioritiseFingerprints(["b2"]);
		await settled();
		expect(world.read).toEqual(["b2"]);
	});
});
