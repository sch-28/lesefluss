import type { BuddyReadSummary } from "@lesefluss/core";
import type { StoredPlace } from "@/services/connectors/file-location";
import { STORING_TEST_FIRST, type WriteAccess } from "@/services/connectors/write-access";
import type { Book } from "@/services/db/schema";
import { UPLOAD_REASONS } from "@/services/sync/original-upload";
import { formatBytes } from "@/utils/format-bytes";

/**
 * Device to cloud, cloud back to this device only, cloud to the connection
 * that already holds the file, the file into a connection, and out of a
 * connection to this device only or to cloud.
 */
export type MoveKind =
	| "upload"
	| "stop-syncing"
	| "to-place"
	| "to-connection"
	| "leave-to-device"
	| "leave-to-cloud";

export type MoveTarget = {
	id: string;
	title: string;
	sub: string;
	isCurrent: boolean;
	/** Null when the place can't take the book; `sub` then says why. */
	move: MoveKind | null;
	/** The reason is about the user's data (space, friends), not a missing feature. */
	isWarning: boolean;
};

export type TargetConnection = {
	id: string;
	label: string;
	kind: string;
	sharedBy: string | null;
	connectedHere: boolean;
	access: WriteAccess;
};

/**
 * A friend who reads this book from the user, and the user's connections
 * shared with them; `readsCloud` when her copy may read the file from
 * Lesefluss cloud too (an active buddy read).
 */
export type FileReader = { name: string; reaches: readonly string[]; readsCloud?: boolean };

export type MoveTargetsInput = {
	current: StoredPlace;
	isSignedIn: boolean;
	/** The server keeps a moved place (`place-moves`); an older one keeps the first. */
	serverMovesPlaces: boolean;
	isOnline: boolean;
	hasFileHere: boolean;
	/** A text book's original: its text syncs on its own, so other devices only lose Upgrade book. */
	isTextBook: boolean;
	/** The text itself reaches other devices: false for one too large to sync or refused for space. */
	textSyncs: boolean;
	/** The file can be downloaded here from the connection it is in: set up here, and this device keeps files. */
	canFetchHere: boolean;
	/** This device can keep a downloaded file, so a move can fetch Lesefluss cloud's copy first. */
	canKeepFiles: boolean;
	isUnreadable: boolean;
	fileBytes: number | null;
	cloudSpace: { usedBytes: number; quotaBytes: number } | null;
	refusal: { needed: number; free: number } | null;
	/** The connection the book has a place in, also while it is in Lesefluss cloud. */
	placeConnectionId: string | null;
	connections: readonly TargetConnection[];
	/** Friends who read the file from the user; null while they are looked up. */
	readers: readonly FileReader[] | null;
	readersFailed: boolean;
};

const NOT_YET = "Moving here isn't possible yet.";
const SIGN_IN_TO_STORE = "Sign in to store books in your own storage.";
const notYet = (input: MoveTargetsInput) => (input.isSignedIn ? NOT_YET : SIGN_IN_TO_STORE);
const OFFLINE = "You're offline.";

export function joinNames(names: readonly string[]): string {
	if (names.length <= 1) return names[0] ?? "";
	return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function readersCutOffText(readers: readonly string[]): string {
	const verb = readers.length === 1 ? "reads" : "read";
	return `${joinNames(readers)} ${verb} this book from you and could not open it after the move.`;
}

/** The readers a move to `connectionId` would cut off; to this device only, every one; to Lesefluss cloud, those who can't read it there. */
function cutOff(readers: readonly FileReader[], to: string | "cloud" | null): string[] {
	return readers
		.filter((r) => (to === "cloud" ? !r.readsCloud : !to || !r.reaches.includes(to)))
		.map((r) => r.name);
}

const NOT_FETCHABLE =
	"Its connection isn't set up on this device, so the file can't be fetched here.";

/** Out of a connection: the file is here, or comes here first. */
function fetchBlock(input: MoveTargetsInput, id: string, title: string): MoveTarget | null {
	if (!input.serverMovesPlaces) return target(id, title, notYet(input));
	if (!input.hasFileHere && !input.canFetchHere) return target(id, title, NOT_FETCHABLE);
	if (input.isUnreadable) return target(id, title, UPLOAD_REASONS.unreadable);
	if (!input.isOnline) return target(id, title, OFFLINE);
	return null;
}

function readersCheck(input: MoveTargetsInput, id: string, title: string, to: string | null) {
	if (input.readers === null)
		return target(id, title, input.readersFailed ? READERS_FAILED : CHECKING_READERS);
	const lost = cutOff(input.readers, to);
	return lost.length > 0 ? target(id, title, readersCutOffText(lost), { isWarning: true }) : null;
}

const FETCHES_FIRST = " The file is downloaded here first.";
const CLOUD_COPY_GOES = " Once it is checked there, the copy in Lesefluss cloud is removed.";

const CHECKING_READERS = "Checking who reads this book from you…";
const READERS_FAILED = "Couldn't check who reads this book from you. Close and try again.";

function target(
	id: string,
	title: string,
	sub: string,
	extra: Partial<Pick<MoveTarget, "isCurrent" | "move" | "isWarning">> = {},
): MoveTarget {
	return { id, title, sub, isCurrent: false, move: null, isWarning: false, ...extra };
}

const TEXT_STAYS_CLAUSE =
	"your other devices still read the book, but can't download its original.";
const TEXT_STAYS = `Y${TEXT_STAYS_CLAUSE.slice(1)}`;

function deviceTarget(input: MoveTargetsInput): MoveTarget {
	const title = "This device";
	const { current } = input;
	if (current.kind === "device")
		return target(
			"device",
			title,
			`Where it is now. ${input.textSyncs ? TEXT_STAYS : "Other devices can't open the file."}`,
			{ isCurrent: true },
		);
	if (current.kind === "storage") {
		const blocked =
			fetchBlock(input, "device", title) ?? readersCheck(input, "device", title, null);
		if (blocked) return blocked;
		return target(
			"device",
			title,
			`Kept on this device only: ${input.textSyncs ? TEXT_STAYS_CLAUSE : "your other devices can't open the file any more."}${input.hasFileHere ? "" : FETCHES_FIRST}`,
			{ move: "leave-to-device" },
		);
	}
	if (current.kind !== "cloud" || !input.hasFileHere)
		return target(
			"device",
			title,
			current.kind === "elsewhere" || (current.kind === "cloud" && !input.hasFileHere)
				? "The file isn't on this device."
				: NOT_YET,
		);
	if (!input.isOnline) return target("device", title, OFFLINE);
	if (input.readers === null)
		return target("device", title, input.readersFailed ? READERS_FAILED : CHECKING_READERS);
	const lost = cutOff(input.readers, null);
	if (lost.length > 0) return target("device", title, readersCutOffText(lost), { isWarning: true });
	const frees = input.fileBytes === null ? "" : ` Frees ${formatBytes(input.fileBytes)}.`;
	return target(
		"device",
		title,
		`The copy in Lesefluss cloud is removed.${frees} ${input.textSyncs ? TEXT_STAYS : "Your other devices can't open the file."}`,
		{ move: "stop-syncing" },
	);
}

function cloudTarget(input: MoveTargetsInput): MoveTarget {
	const title = "Lesefluss cloud";
	const { current } = input;
	if (current.kind === "cloud")
		return target("cloud", title, "Where it is now. Your other devices can open it.", {
			isCurrent: true,
		});
	if (!input.isSignedIn) return target("cloud", title, "Sign in to keep files in Lesefluss cloud.");
	if (current.kind === "storage") {
		const blocked =
			fetchBlock(input, "cloud", title) ?? readersCheck(input, "cloud", title, "cloud");
		if (blocked) return blocked;
	} else if (!input.hasFileHere) return target("cloud", title, "The file isn't on this device.");
	if (input.isUnreadable) return target("cloud", title, UPLOAD_REASONS.unreadable);
	if (!input.isOnline) return target("cloud", title, OFFLINE);
	const free = input.cloudSpace
		? Math.max(0, input.cloudSpace.quotaBytes - input.cloudSpace.usedBytes)
		: null;
	const needed = input.refusal?.needed ?? input.fileBytes;
	// A past refusal only counts until the live space is known: freeing space must reopen the move.
	const isFull = needed !== null && free !== null ? needed > free : input.refusal !== null;
	if (isFull)
		return target(
			"cloud",
			title,
			`Not enough space: needs ${formatBytes(needed ?? 0)}, ${formatBytes(free ?? input.refusal?.free ?? 0)} left.`,
			{ isWarning: true },
		);
	const sub =
		needed === null
			? "Uses your Lesefluss cloud space."
			: free === null
				? `Needs ${formatBytes(needed)}.`
				: `Needs ${formatBytes(needed)}, ${formatBytes(free)} left.`;
	if (current.kind === "storage")
		return target(
			"cloud",
			title,
			`${sub} The old file stays in your storage unless you remove it below.${input.hasFileHere ? "" : FETCHES_FIRST}`,
			{ move: "leave-to-cloud" },
		);
	return target("cloud", title, sub, { move: "upload" });
}

/** Friends reading the book from the user keep it only through a connection shared with them. */
function readersBlock(input: MoveTargetsInput, c: TargetConnection): MoveTarget | null {
	return readersCheck(input, `connection:${c.id}`, c.label, c.id);
}

function connectionTarget(input: MoveTargetsInput, c: TargetConnection): MoveTarget {
	const id = `connection:${c.id}`;
	const { current } = input;
	const isPlace = c.id === input.placeConnectionId;
	if (current.kind === "storage" && isPlace)
		return target(
			id,
			c.label,
			c.connectedHere ? "Where it is now." : "Where it is now. Not set up on this device.",
			{ isCurrent: true },
		);
	if (current.kind === "cloud" && isPlace) {
		if (!c.connectedHere) return target(id, c.label, "Not set up on this device.");
		if (!input.isOnline) return target(id, c.label, OFFLINE);
		const blocked = readersBlock(input, c);
		if (blocked) return blocked;
		return target(id, c.label, `The file is there already.${CLOUD_COPY_GOES}`, {
			move: "to-place",
		});
	}
	if (c.kind !== "s3") return target(id, c.label, "Catalogs can't store books.");
	if (c.sharedBy) return target(id, c.label, "Shared with you, read only.");
	if (!c.connectedHere) return target(id, c.label, "Not set up on this device.");
	if (c.access === "read-only") return target(id, c.label, "Read only: its key can't store books.");
	if (c.access === "untested") return target(id, c.label, STORING_TEST_FIRST);
	if (!input.serverMovesPlaces) return target(id, c.label, notYet(input));
	if (current.kind === "storage") {
		const blocked = fetchBlock(input, id, c.label) ?? readersBlock(input, c);
		if (blocked) return blocked;
		const fetches = input.hasFileHere ? "" : FETCHES_FIRST;
		return target(
			id,
			c.label,
			`Your devices with this connection can open it from here. The old file stays unless you remove it below.${fetches}`,
			{ move: "to-connection" },
		);
	}
	const fetchesFromCloud = !input.hasFileHere && current.kind === "cloud";
	if (!input.hasFileHere && !fetchesFromCloud)
		return target(id, c.label, "The file isn't on this device.");
	if (fetchesFromCloud && !input.canKeepFiles)
		return target(id, c.label, "This device can't download the file to store it there.");
	if (input.isUnreadable) return target(id, c.label, UPLOAD_REASONS.unreadable);
	if (!input.isOnline) return target(id, c.label, OFFLINE);
	const blocked = readersBlock(input, c);
	if (blocked) return blocked;
	const frees = current.kind === "cloud" ? CLOUD_COPY_GOES : "";
	const size = input.fileBytes === null ? "" : ` Stores ${formatBytes(input.fileBytes)}.`;
	const fetches = fetchesFromCloud ? FETCHES_FIRST : "";
	return target(
		id,
		c.label,
		`Your devices with this connection can open it from here.${size}${frees}${fetches}`,
		{
			move: "to-connection",
		},
	);
}

export function moveTargets(input: MoveTargetsInput): MoveTarget[] {
	const { current } = input;
	const lostPlace =
		current.kind === "storage" && !input.connections.some((c) => c.id === current.connectionId)
			? [
					target(
						`connection:${current.connectionId}`,
						"Your storage",
						"Where it is now. Not set up on this device.",
						{
							isCurrent: true,
						},
					),
				]
			: [];
	return [
		deviceTarget(input),
		cloudTarget(input),
		...input.connections.map((c) => connectionTarget(input, c)),
		...lostPlace,
	];
}

/**
 * Friends whose copy of this book reads the user's file: the members of a buddy
 * read on the user's own book. The origin is the user's only when the read's
 * origin key is the book's own, not when she joined someone's read with her file.
 */
export function readersOf(
	reads: readonly Pick<BuddyReadSummary, "originKey" | "members">[],
	book: Pick<Book, "originKey" | "isCopy">,
): string[] {
	if (book.isCopy || !book.originKey) return [];
	const names = new Map<string, string>();
	for (const read of reads) {
		if (read.originKey !== book.originKey) continue;
		for (const member of read.members) {
			if (!member.isSelf) names.set(member.identity.userId, member.identity.name);
		}
	}
	return [...names.values()];
}
