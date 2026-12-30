import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	native: true,
	connection: "wifi" as "wifi" | "cellular" | "none",
	metered: false,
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
	readMs: 1,
	cancelled: [] as string[],
	invalidated: [] as Array<{
		queryKey: unknown[];
		refetchType?: string;
		predicate?: (q: { queryKey: unknown[] }) => boolean;
	}>,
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
vi.mock("../../device-info", () => ({ isNetworkMetered: async () => world.metered }));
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
	readStorageFingerprint: async (id: string, { signal }: { signal?: AbortSignal } = {}) => {
		world.reading++;
		world.mostAtOnce = Math.max(world.mostAtOnce, world.reading);
		world.read.push(id);
		world.events.push(`read ${id}`);
		world.onRead?.(id);
		try {
			await new Promise<void>((resolve, reject) => {
				const timer = setTimeout(resolve, world.readMs);
				const cancel = () => {
					clearTimeout(timer);
					world.cancelled.push(id);
					reject(new Error("CANCELLED"));
				};
				if (signal?.aborted) cancel();
				signal?.addEventListener("abort", cancel);
			});
		} finally {
			world.reading--;
		}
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
vi.mock("../../query-client", () => ({
	queryClient: {
		invalidateQueries: async (filters: (typeof world.invalidated)[number]) => {
			world.invalidated.push(filters);
		},
	},
}));
vi.mock("../../social/collection-shares", () => ({
	scheduleSharedCopyLinks: () => {
		world.linked++;
	},
}));
vi.mock("../../../utils/log", () => ({ log: { warn: () => {} } }));

const queue = await import("../storage-fingerprint-queue");

const books = (n: number) => Array.from({ length: n }, (_, i) => `b${i + 1}`);
const settled = () => queue._fingerprintQueueSettledForTests();
const failedMarks = () =>
	JSON.parse(world.prefs.get("storage-fingerprint-queue") ?? "{}").failed ?? {};
/** The app closed and opened again: memory gone, what Preferences kept stays. */
const restart = () => queue._resetFingerprintQueueForTests();

beforeEach(() => {
	restart();
	Object.assign(world, {
		native: true,
		connection: "wifi",
		metered: false,
		appActive: true,
		waiting: [],
		read: [],
		reading: 0,
		mostAtOnce: 0,
		events: [],
		linked: 0,
		onRead: null,
		readMs: 1,
		cancelled: [],
		invalidated: [],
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

	it("refreshes only the sent books at once, never every mounted book list mid-scroll (LESE-425)", async () => {
		world.waiting = books(10);
		queue.startFingerprintQueue();
		await settled();
		const bookKeys = world.invalidated.filter((f) => f.queryKey[0] === "books");
		expect(bookKeys.filter((f) => f.queryKey.length === 1)).toEqual([
			{ queryKey: ["books"], refetchType: "none" },
		]);
		expect(bookKeys.filter((f) => f.queryKey.length === 2).map((f) => f.queryKey[1])).toEqual(
			expect.arrayContaining(books(10)),
		);
		const detail = bookKeys.find((f) => f.queryKey[1] === "b1");
		expect(detail?.predicate?.({ queryKey: ["books", "b1"] })).toBe(true);
		expect(detail?.predicate?.({ queryKey: ["books", "b1", "content"] })).toBe(false);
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

	it("reads nothing on metered Wi-Fi such as a phone hotspot (LESE-421.2)", async () => {
		world.metered = true;
		world.waiting = books(2);
		queue.startFingerprintQueue();
		await settled();
		expect(world.read).toEqual([]);
		world.metered = false;
		world.networkListener?.({ connectionType: "wifi" });
		await settled();
		expect(world.read.sort()).toEqual(books(2));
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

	it("stops the read under way and takes no new book once the reader opens a streamed one mid-pass (LESE-420)", async () => {
		world.waiting = books(4);
		world.readMs = 60_000;
		let release = () => {};
		world.onRead = (id) => {
			if (id === "b1") release = queue.holdFingerprintQueue();
		};
		queue.startFingerprintQueue();
		await settled();
		expect(world.read).toEqual(["b1"]);
		expect(world.cancelled).toEqual(["b1"]);
		expect(failedMarks()).toEqual({});
		world.onRead = null;
		world.readMs = 1;
		release();
		await settled();
		expect(world.waiting).toEqual([]);
	});

	it("stops the reads under way at once when the phone leaves Wi-Fi, without marking the books (LESE-420)", async () => {
		world.waiting = books(3);
		world.readMs = 60_000;
		world.onRead = (id) => {
			if (id !== "b2") return;
			world.connection = "cellular";
			world.networkListener?.({ connectionType: "cellular" });
		};
		queue.startFingerprintQueue();
		await settled();
		expect(world.cancelled.sort()).toEqual(["b1", "b2"]);
		expect(world.read).not.toContain("b3");
		expect(failedMarks()).toEqual({});
		world.onRead = null;
		world.readMs = 1;
		world.connection = "wifi";
		world.networkListener?.({ connectionType: "wifi" });
		await settled();
		expect(world.waiting).toEqual([]);
	});

	it("stops the read under way when the app goes to the background (LESE-420)", async () => {
		world.waiting = ["b1"];
		world.readMs = 60_000;
		world.onRead = () => {
			world.appActive = false;
			world.appListener?.({ isActive: false });
		};
		queue.startFingerprintQueue();
		await settled();
		expect(world.cancelled).toEqual(["b1"]);
		expect(failedMarks()).toEqual({});
	});

	it("does not mark a read it stopped even when the reader is left again before the read ends (LESE-420)", async () => {
		world.waiting = ["b1"];
		world.readMs = 60_000;
		world.onRead = () => {
			world.onRead = null;
			world.readMs = 1;
			queue.holdFingerprintQueue()();
		};
		queue.startFingerprintQueue();
		await settled();
		expect(world.cancelled).toEqual(["b1"]);
		expect(failedMarks()).toEqual({});
	});

	it("ends a pass whose state check throws without a worker left reading (LESE-420)", async () => {
		world.waiting = books(6);
		let checks = 0;
		const getState = vi
			.spyOn((await import("@capacitor/app")).App, "getState")
			.mockImplementation(async () => {
				checks++;
				if (checks === 3) throw new Error("plugin gone");
				return { isActive: world.appActive };
			});
		try {
			queue.startFingerprintQueue();
			await settled();
			expect(world.reading).toBe(0);
		} finally {
			getState.mockRestore();
		}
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

	it("tells which connections it could not reach, until a read from one works again (LESE-420)", async () => {
		world.waiting = ["n1", "d1"];
		world.connectorOf.set("d1", "drive");
		world.failWith.set("n1", "SOURCE_NOT_SET_UP");
		queue.startFingerprintQueue();
		await settled();
		expect([...queue.fingerprintConnectionsDown()]).toEqual(["nas"]);
		world.failWith.clear();
		queue.kickFingerprintQueue();
		await settled();
		expect([...queue.fingerprintConnectionsDown()]).toEqual([]);
	});

	it("gives up on a book with the reason, so the share sheet can say why (LESE-420)", async () => {
		world.waiting = ["big"];
		world.failWith.set("big", "IMPORT_TOO_LARGE");
		queue.startFingerprintQueue();
		await settled();
		expect(await queue.fingerprintsGivenUp(["big", "other"])).toEqual([
			{ bookId: "big", code: "IMPORT_TOO_LARGE" },
		]);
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
		expect((await queue.fingerprintsGivenUp(["gone", "other"])).map((g) => g.bookId)).toEqual([
			"gone",
		]);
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
