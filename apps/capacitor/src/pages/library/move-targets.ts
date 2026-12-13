import type { BuddyReadSummary } from "@lesefluss/core";
import type { StoredPlace } from "@/services/connectors/file-location";
import type { WriteAccess } from "@/services/connectors/write-access";
import type { Book } from "@/services/db/schema";
import { UPLOAD_REASONS } from "@/services/sync/original-upload";
import { formatBytes } from "@/utils/format-bytes";

/** Device to cloud, cloud back to this device only, cloud to the connection that already holds the file. */
export type MoveKind = "upload" | "stop-syncing" | "to-place";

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

export type MoveTargetsInput = {
	current: StoredPlace;
	isSignedIn: boolean;
	isOnline: boolean;
	hasFileHere: boolean;
	isUnreadable: boolean;
	fileBytes: number | null;
	cloudSpace: { usedBytes: number; quotaBytes: number } | null;
	refusal: { needed: number; free: number } | null;
	/** The connection the book has a place in, also while it is in Lesefluss cloud. */
	placeConnectionId: string | null;
	connections: readonly TargetConnection[];
	/** Friends whose copy reads the file from Lesefluss cloud; null while they are looked up. */
	readers: readonly string[] | null;
	readersFailed: boolean;
};

const NOT_YET = "Moving here isn't possible yet.";
const OFFLINE = "You're offline.";

export function joinNames(names: readonly string[]): string {
	if (names.length <= 1) return names[0] ?? "";
	return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function readersCutOffText(readers: readonly string[]): string {
	const verb = readers.length === 1 ? "reads" : "read";
	return `${joinNames(readers)} ${verb} this book from you and could not open it after the move.`;
}

function target(
	id: string,
	title: string,
	sub: string,
	extra: Partial<Pick<MoveTarget, "isCurrent" | "move" | "isWarning">> = {},
): MoveTarget {
	return { id, title, sub, isCurrent: false, move: null, isWarning: false, ...extra };
}

function deviceTarget(input: MoveTargetsInput): MoveTarget {
	const title = "This device";
	const { current } = input;
	if (current.kind === "device")
		return target("device", title, "Where it is now. Other devices can't open the file.", {
			isCurrent: true,
		});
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
		return target(
			"device",
			title,
			input.readersFailed
				? "Couldn't check who reads this book from you. Close and try again."
				: "Checking who reads this book from you…",
		);
	if (input.readers.length > 0)
		return target("device", title, readersCutOffText(input.readers), { isWarning: true });
	const frees = input.fileBytes === null ? "" : ` Frees ${formatBytes(input.fileBytes)}.`;
	return target(
		"device",
		title,
		`Leaves Lesefluss cloud.${frees} Your other devices can't open the file.`,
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
	if (!input.hasFileHere)
		return target(
			"cloud",
			title,
			current.kind === "storage"
				? "Turn on Keep offline first: the copy is uploaded from this device."
				: "The file isn't on this device.",
		);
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
	return target("cloud", title, sub, { move: "upload" });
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
		return target(id, c.label, "The file is there already. Leaves Lesefluss cloud once checked.", {
			move: "to-place",
		});
	}
	if (c.kind !== "s3") return target(id, c.label, "Catalogues can't store books.");
	if (c.sharedBy) return target(id, c.label, "Shared with you, read only.");
	if (!c.connectedHere) return target(id, c.label, "Not set up on this device.");
	if (c.access === "read-only") return target(id, c.label, "Read only: its key can't store books.");
	if (c.access === "untested")
		return target(id, c.label, "Run the storing test in Your storage first.");
	return target(id, c.label, NOT_YET);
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
