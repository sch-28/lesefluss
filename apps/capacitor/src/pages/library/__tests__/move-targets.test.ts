import { describe, expect, it } from "vitest";
import {
	type MoveTargetsInput,
	moveTargets,
	readersCutOffText,
	readersOf,
	type TargetConnection,
} from "../move-targets";

const MB = 1024 * 1024;

const reader = (name: string, reaches: string[] = []) => ({ name, reaches });

const s3 = (over: Partial<TargetConnection> = {}): TargetConnection => ({
	id: "s3",
	label: "MinIO home",
	kind: "s3",
	sharedBy: null,
	connectedHere: true,
	access: "store-and-remove",
	...over,
});

const input = (over: Partial<MoveTargetsInput> = {}): MoveTargetsInput => ({
	current: { kind: "device" },
	isSignedIn: true,
	serverMovesPlaces: false,
	isOnline: true,
	hasFileHere: true,
	isTextBook: false,
	textSyncs: false,
	canFetchHere: true,
	canKeepFiles: true,
	isUnreadable: false,
	fileBytes: 184 * MB,
	cloudSpace: { usedBytes: 288 * MB, quotaBytes: 500 * MB },
	refusal: null,
	placeConnectionId: null,
	connections: [],
	readers: [],
	readersFailed: false,
	...over,
});

const byId = (targets: ReturnType<typeof moveTargets>, id: string) => {
	const found = targets.find((t) => t.id === id);
	if (!found) throw new Error(`no target ${id}`);
	return found;
};

describe("Move sheet places (LESE-397.2)", () => {
	it("lists this device as the current place and offers Lesefluss cloud with the space it needs", () => {
		const targets = moveTargets(input());
		expect(byId(targets, "device")).toMatchObject({ isCurrent: true, move: null });
		expect(byId(targets, "cloud")).toMatchObject({
			move: "upload",
			sub: "Needs 184 MB, 212 MB left.",
			isWarning: false,
		});
	});

	it("disables a full Lesefluss cloud with the space it lacks", () => {
		const full = byId(
			moveTargets(input({ cloudSpace: { usedBytes: 400 * MB, quotaBytes: 500 * MB } })),
			"cloud",
		);
		expect(full).toMatchObject({ move: null, isWarning: true });
		expect(full.sub).toBe("Not enough space: needs 184 MB, 100 MB left.");
		const refused = byId(
			moveTargets(input({ cloudSpace: null, refusal: { needed: 190 * MB, free: 10 * MB } })),
			"cloud",
		);
		expect(refused).toMatchObject({ move: null, isWarning: true });
		expect(refused.sub).toBe("Not enough space: needs 190 MB, 10 MB left.");
	});

	it("offers Lesefluss cloud again once space was freed after a refusal", () => {
		const cloud = byId(
			moveTargets(input({ refusal: { needed: 190 * MB, free: 10 * MB } })),
			"cloud",
		);
		expect(cloud).toMatchObject({ move: "upload", isWarning: false });
		expect(cloud.sub).toBe("Needs 190 MB, 212 MB left.");
	});

	it("disables Lesefluss cloud signed out, offline or without the file here", () => {
		expect(byId(moveTargets(input({ isSignedIn: false })), "cloud").move).toBeNull();
		expect(byId(moveTargets(input({ isOnline: false })), "cloud").sub).toBe("You're offline.");
		const streamed = byId(
			moveTargets(
				input({
					current: { kind: "storage", connectionId: "s3" },
					hasFileHere: false,
					placeConnectionId: "s3",
					connections: [s3()],
				}),
			),
			"cloud",
		);
		expect(streamed.move).toBeNull();
		expect(streamed.sub).toBe("Moving here isn't possible yet.");
	});

	it("gives every connection that can't take the book its reason", () => {
		const targets = moveTargets(
			input({
				connections: [
					s3({ id: "opds", label: "Calibre", kind: "opds" }),
					s3({ id: "anna", label: "Anna's storage", sharedBy: "anna" }),
					s3({ id: "ro", label: "Read-only bucket", access: "read-only" }),
					s3({ id: "new", label: "New bucket", access: "untested" }),
					s3({ id: "far", label: "Office", connectedHere: false }),
					s3({ id: "ok", label: "MinIO home" }),
				],
			}),
		);
		const sub = (id: string) => byId(targets, `connection:${id}`).sub;
		expect(sub("opds")).toBe("Catalogs can't store books.");
		expect(sub("anna")).toBe("Shared with you, read only.");
		expect(sub("ro")).toBe("Read only: its key can't store books.");
		expect(sub("new")).toBe('Run "Test storing books" from its ⋯ menu in Your storage first.');
		expect(sub("far")).toBe("Not set up on this device.");
		expect(sub("ok")).toBe("Moving here isn't possible yet.");
		expect(targets.filter((t) => t.id.startsWith("connection:")).every((t) => !t.move)).toBe(true);
	});

	it("asks to sign in, not to wait, for a connection that could store books", () => {
		const targets = moveTargets(
			input({ isSignedIn: false, serverMovesPlaces: false, connections: [s3({ id: "ok" })] }),
		);
		expect(byId(targets, "connection:ok").sub).toBe("Sign in to store books in your own storage.");
	});

	it("offers this device from Lesefluss cloud, blocked while friends read the book from it, naming them", () => {
		const cloud = input({ current: { kind: "cloud" } });
		expect(byId(moveTargets(cloud), "device").move).toBe("stop-syncing");
		const blocked = byId(
			moveTargets({ ...cloud, readers: [reader("Ben"), reader("Mia")] }),
			"device",
		);
		expect(blocked).toMatchObject({ move: null, isWarning: true });
		expect(blocked.sub).toBe(
			"Ben and Mia read this book from you and could not open it after the move.",
		);
		expect(byId(moveTargets({ ...cloud, readers: null }), "device").move).toBeNull();
		expect(byId(moveTargets({ ...cloud, hasFileHere: false }), "device").move).toBeNull();
	});

	it("says why this device can't be checked: offline first, then a failed lookup of who reads it", () => {
		const cloud = input({ current: { kind: "cloud" }, readers: null });
		expect(byId(moveTargets({ ...cloud, isOnline: false }), "device").sub).toBe("You're offline.");
		expect(byId(moveTargets({ ...cloud, readersFailed: true }), "device").sub).toBe(
			"Couldn't check who reads this book from you. Close and try again.",
		);
	});

	it("moves a book in Lesefluss cloud to the connection that holds its file, whatever the key may do", () => {
		const targets = moveTargets(
			input({
				current: { kind: "cloud" },
				hasFileHere: false,
				placeConnectionId: "s3",
				connections: [s3({ access: "read-only" })],
			}),
		);
		expect(byId(targets, "connection:s3").move).toBe("to-place");
		expect(byId(targets, "device").move).toBeNull();
	});

	it("keeps a place whose connection is gone as the current option", () => {
		const targets = moveTargets(
			input({ current: { kind: "storage", connectionId: "gone" }, placeConnectionId: "gone" }),
		);
		expect(byId(targets, "connection:gone")).toMatchObject({
			isCurrent: true,
			title: "Your storage",
		});
	});
});

describe("moving into the user's own storage (LESE-397.3)", () => {
	const moving = (over: Partial<MoveTargetsInput> = {}) =>
		input({ serverMovesPlaces: true, connections: [s3({ id: "ok" })], ...over });
	const ok = (over: Partial<MoveTargetsInput> = {}) =>
		byId(moveTargets(moving(over)), "connection:ok");

	it("offers a storable connection once the server keeps moves, from this device or the cloud", () => {
		expect(ok()).toMatchObject({ move: "to-connection", isWarning: false });
		expect(ok().sub).toContain("Your devices with this connection can open it from here.");
		expect(ok({ current: { kind: "cloud" } }).sub).toContain(
			"Once it is checked there, the copy in Lesefluss cloud is removed.",
		);
		expect(ok({ serverMovesPlaces: false }).move).toBeNull();
	});

	it("needs the file on this device or in Lesefluss cloud, readable, and a connection", () => {
		expect(ok({ current: { kind: "device" }, hasFileHere: false }).sub).toBe(
			"The file isn't on this device.",
		);
		expect(ok({ isUnreadable: true }).move).toBeNull();
		expect(ok({ isOnline: false }).sub).toBe("You're offline.");
	});

	it("is blocked, naming them, while friends who read it can't reach that connection", () => {
		const blocked = ok({ readers: [reader("Ben", ["other"]), reader("Mia", ["ok"])] });
		expect(blocked).toMatchObject({ move: null, isWarning: true });
		expect(blocked.sub).toBe("Ben reads this book from you and could not open it after the move.");
		expect(ok({ readers: [reader("Mia", ["ok"])] }).move).toBe("to-connection");
	});

	it("waits for who reads the book, and says when that lookup failed", () => {
		expect(ok({ readers: null }).sub).toBe("Checking who reads this book from you…");
		expect(ok({ readers: null, readersFailed: true }).sub).toContain("Couldn't check");
		expect(ok({ readers: null }).move).toBeNull();
	});

	it("blocks this device for every reader, and the place connection for those it doesn't reach", () => {
		const cloud = moving({ current: { kind: "cloud" }, placeConnectionId: "ok" });
		const readers = [reader("Ben", ["ok"])];
		expect(byId(moveTargets({ ...cloud, readers }), "device").move).toBeNull();
		expect(byId(moveTargets({ ...cloud, readers }), "connection:ok").move).toBe("to-place");
		expect(
			byId(moveTargets({ ...cloud, readers: [reader("Ben")] }), "connection:ok").move,
		).toBeNull();
	});
});

describe("moving out of the user's own storage (LESE-397.4)", () => {
	const fromStorage = (over: Partial<MoveTargetsInput> = {}) =>
		moveTargets(
			input({
				serverMovesPlaces: true,
				current: { kind: "storage", connectionId: "old" },
				placeConnectionId: "old",
				connections: [s3({ id: "old", label: "Old" }), s3({ id: "new", label: "New" })],
				...over,
			}),
		);

	it("offers this device, Lesefluss cloud and another connection, the place staying current", () => {
		const targets = fromStorage();
		expect(byId(targets, "device")).toMatchObject({ move: "leave-to-device" });
		expect(byId(targets, "device").sub).toContain("other devices can't open the file");
		expect(byId(targets, "cloud")).toMatchObject({ move: "leave-to-cloud" });
		expect(byId(targets, "cloud").sub).toContain(
			"The old file stays in your storage unless you remove it below.",
		);
		expect(byId(targets, "connection:new").move).toBe("to-connection");
		expect(byId(targets, "connection:old").isCurrent).toBe(true);
	});

	it("downloads the file first when it isn't here, and only from a connection set up here", () => {
		const streamed = fromStorage({ hasFileHere: false });
		for (const id of ["device", "cloud", "connection:new"]) {
			expect(byId(streamed, id).move).not.toBeNull();
			expect(byId(streamed, id).sub).toContain("The file is downloaded here first.");
		}
		const unreachable = fromStorage({ hasFileHere: false, canFetchHere: false });
		for (const id of ["device", "cloud", "connection:new"]) {
			expect(byId(unreachable, id).move).toBeNull();
			expect(byId(unreachable, id).sub).toContain("can't be fetched here");
		}
		expect(byId(fromStorage({ canFetchHere: false }), "device").move).toBe("leave-to-device");
	});

	it("needs the server to keep moves, and to be online", () => {
		expect(byId(fromStorage({ serverMovesPlaces: false }), "device").move).toBeNull();
		expect(byId(fromStorage({ serverMovesPlaces: false }), "cloud").move).toBeNull();
		expect(byId(fromStorage({ isOnline: false }), "cloud").sub).toBe("You're offline.");
		expect(byId(fromStorage({ isSignedIn: false }), "cloud").move).toBeNull();
	});

	it("cuts off friends: every one for this device, those outside a buddy read for the cloud", () => {
		const ben = { ...reader("Ben", ["old", "new"]), readsCloud: true };
		const mia = { ...reader("Mia", ["old"]), readsCloud: false };
		const targets = fromStorage({ readers: [ben, mia] });
		expect(byId(targets, "device")).toMatchObject({ move: null, isWarning: true });
		expect(byId(targets, "device").sub).toContain("Ben and Mia read");
		expect(byId(targets, "cloud").sub).toBe(
			"Mia reads this book from you and could not open it after the move.",
		);
		expect(byId(targets, "connection:new").sub).toContain("Mia reads");
		expect(byId(fromStorage({ readers: [ben] }), "cloud").move).toBe("leave-to-cloud");
		expect(byId(fromStorage({ readers: null }), "cloud").move).toBeNull();
	});

	it("still refuses a full Lesefluss cloud", () => {
		const full = fromStorage({ cloudSpace: { usedBytes: 490 * MB, quotaBytes: 500 * MB } });
		expect(byId(full, "cloud")).toMatchObject({ move: null, isWarning: true });
	});
});

describe("a text book's original (LESE-397.6)", () => {
	const text = (over: Partial<MoveTargetsInput> = {}) =>
		input({ isTextBook: true, textSyncs: true, ...over });
	const stays = "Your other devices still read the book, but can't download its original.";

	it("says other devices keep reading it wherever the file goes", () => {
		expect(byId(moveTargets(text()), "device").sub).toBe(`Where it is now. ${stays}`);
		const fromCloud = byId(moveTargets(text({ current: { kind: "cloud" } })), "device");
		expect(fromCloud.move).toBe("stop-syncing");
		expect(fromCloud.sub).toContain(stays);
		const fromStorage = byId(
			moveTargets(
				text({
					current: { kind: "storage", connectionId: "s3" },
					serverMovesPlaces: true,
					placeConnectionId: "s3",
					connections: [s3()],
				}),
			),
			"device",
		);
		expect(fromStorage.move).toBe("leave-to-device");
		expect(fromStorage.sub).toBe(
			"Kept on this device only: your other devices still read the book, but can't download its original.",
		);
	});

	it("fetches the file from Lesefluss cloud first when it isn't here (LESE-412.4)", () => {
		for (const make of [text, input]) {
			const target = byId(
				moveTargets(
					make({
						current: { kind: "cloud" },
						hasFileHere: false,
						serverMovesPlaces: true,
						connections: [s3({ id: "ok" })],
					}),
				),
				"connection:ok",
			);
			expect(target.move).toBe("to-connection");
			expect(target.sub).toMatch(/The file is downloaded here first\.$/);
		}
	});

	it("can't fetch the file for the move on a device that keeps no files", () => {
		const target = byId(
			moveTargets(
				input({
					current: { kind: "cloud" },
					hasFileHere: false,
					canKeepFiles: false,
					serverMovesPlaces: true,
					connections: [s3({ id: "ok" })],
				}),
			),
			"connection:ok",
		);
		expect(target.move).toBeNull();
		expect(target.sub).toBe("This device can't download the file to store it there.");
	});
});

describe("friends who read the user's file", () => {
	const member = (userId: string, name: string, isSelf = false) => ({
		identity: { userId, handle: userId, name, avatarUrl: null },
		isSelf,
		percent: null,
		finished: false,
	});

	it("names the other members of buddy reads on the user's own book, once each", () => {
		const reads = [
			{ originKey: "k1", members: [member("me", "Me", true), member("ben", "Ben")] },
			{ originKey: "k1", members: [member("ben", "Ben"), member("mia", "Mia")] },
			{ originKey: "other", members: [member("tom", "Tom")] },
		];
		expect(readersOf(reads, { originKey: "k1", isCopy: false })).toEqual(["Ben", "Mia"]);
		expect(readersOf(reads, { originKey: "k1", isCopy: true })).toEqual([]);
		expect(readersOf(reads, { originKey: null, isCopy: false })).toEqual([]);
	});

	it("says one reader in the singular", () => {
		expect(readersCutOffText(["Ben"])).toBe(
			"Ben reads this book from you and could not open it after the move.",
		);
		expect(readersCutOffText(["Ben", "Mia", "Tom"])).toContain("Ben, Mia and Tom read");
	});
});
