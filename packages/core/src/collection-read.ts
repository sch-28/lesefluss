import { z } from "zod";
import { COLLECTION_SHARE_ENTRIES_MAX } from "./collection-share";
import type { SocialIdentity } from "./social";
import { buddyReadErrorMessage } from "./social";

/** `invited_by_me` and `invited_by_them`: one side asked, the other has not answered. */
export type CollectionReadState = "invited_by_me" | "invited_by_them" | "active";

/** One member's hold on one place of the list; `missing` when they have no book for it. */
export type CollectionReadEntryState = "missing" | "unread" | "reading" | "finished";

export const CollectionReadBodySchema = z.object({
	shareId: z.string().uuid(),
	action: z.enum(["invite", "join", "leave"]),
});
export type CollectionReadBody = z.infer<typeof CollectionReadBodySchema>;

export const CollectionReadStartBodySchema = z.object({
	shareId: z.string().uuid(),
	index: z
		.number()
		.int()
		.min(0)
		.max(COLLECTION_SHARE_ENTRIES_MAX - 1),
	/** The list version the place was read from; a newer list answers `unavailable`. */
	version: z.number().int().min(1).max(2_000_000_000),
});
export type CollectionReadStartBody = z.infer<typeof CollectionReadStartBodySchema>;

export type CollectionReadPlace = {
	/** The place in the shared list, from 0. */
	index: number;
	number: number | null;
	title: string;
};

export type CollectionReadMember = {
	identity: SocialIdentity;
	isSelf: boolean;
	/** Null when nothing of the list is left for them to read, or they hold none of it (`finishedCount` 0). */
	current: CollectionReadPlace | null;
	finishedCount: number;
	/** The viewer's own book at this member's place, when the viewer has one. */
	viewerBookId: string | null;
};

/**
 * What the viewer can do about the next place: `start` its buddy read,
 * `join` the one the other started, wait (`invited`), go on reading it
 * (`together`), or nothing because only the other has the book and has not
 * started it (`theirs`).
 */
export type CollectionReadNextState = "start" | "join" | "invited" | "together" | "theirs";

export type CollectionReadNext = {
	place: CollectionReadPlace;
	state: CollectionReadNextState;
	mine: CollectionReadEntryState;
	theirs: CollectionReadEntryState;
	buddyReadId: string | null;
	/** The pending invite `join` answers; null when it lapsed and starting the place asks again. */
	inviteId: string | null;
	/** The viewer's own book for the place. */
	bookId: string | null;
};

export type CollectionRead = {
	shareId: string;
	version: number;
	entryCount: number;
	/** The viewer first. */
	members: CollectionReadMember[];
	/** The furthest place both finished. */
	lastShared: CollectionReadPlace | null;
	/** The place after it that at least one of them has; null at the end of the list. */
	next: CollectionReadNext | null;
	/** Places past `lastShared` neither has, the first few by name. */
	skipped: CollectionReadPlace[];
	skippedCount: number;
};

export const COLLECTION_READ_SKIPPED_NAMED = 3;

export type CollectionReadStep = {
	mine: CollectionReadEntryState;
	theirs: CollectionReadEntryState;
};

/**
 * Where one reader is in a list: the furthest place they are reading, else the
 * first one they have and have not finished after the furthest finished one.
 */
export function currentPlace(states: readonly CollectionReadEntryState[]): number | null {
	const reading = states.lastIndexOf("reading");
	if (reading >= 0) return reading;
	const unread = states.indexOf("unread", states.lastIndexOf("finished") + 1);
	return unread >= 0 ? unread : null;
}

/**
 * Two readers on one ordered list. Nothing here holds anyone back: `next` is
 * only where the two meet again, the place after the furthest one both
 * finished, with the places neither has passed over.
 */
export function collectionReadTrack(steps: readonly CollectionReadStep[]): {
	mine: number | null;
	theirs: number | null;
	lastShared: number | null;
	next: number | null;
	skipped: number[];
} {
	let lastShared = -1;
	steps.forEach((step, i) => {
		if (step.mine === "finished" && step.theirs === "finished") lastShared = i;
	});
	let next: number | null = null;
	const skipped: number[] = [];
	for (let i = lastShared + 1; i < steps.length; i++) {
		const step = steps[i] as CollectionReadStep;
		if (step.mine === "missing" && step.theirs === "missing") skipped.push(i);
		else if (next === null) next = i;
	}
	return {
		mine: currentPlace(steps.map((s) => s.mine)),
		theirs: currentPlace(steps.map((s) => s.theirs)),
		lastShared: lastShared >= 0 ? lastShared : null,
		next,
		skipped,
	};
}

/** User-facing copy for a refused collection buddy read action. */
export function collectionReadErrorMessage(reason: string | undefined): string {
	switch (reason) {
		case "unavailable":
			return "This list changed or is no longer shared. Reload and try again.";
		case "not_shareable":
			return "This book can't be read together: it needs a synced book or the same file on both sides.";
		case "already_member":
			return "You are already reading this book in another buddy read.";
		case "partner_busy":
			return "Your friend is already reading this book in another buddy read.";
		default:
			return buddyReadErrorMessage(reason);
	}
}
