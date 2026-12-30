import {
	highlightSnippet,
	type OwnHighlightShare,
	PROFILE_HIGHLIGHT_MAX_CHARS,
	PROFILE_HIGHLIGHTS_PER_BOOK,
	type ProfileHighlight,
	type ProfileHighlightShareBody,
	type SharedHighlightContent,
} from "@lesefluss/core";
import { and, count, desc, eq, inArray, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import { type DbExecutor, db, type Tx } from "~/db";
import {
	socialFeedEvent,
	socialProfile,
	socialProfileHighlight,
	syncBooks,
	syncHighlights,
	syncSeries,
} from "~/db/schema";
import { isSharingSuspended } from "~/lib/moderation/restrictions";
import { SocialError } from "./errors";
import { dayOf } from "./profile-stats";
import { areFriends } from "./relationship";

/** Books whose highlights may reach friends: live, not hidden, not a saved article. */
export function profileBookShown(): SQL {
	return and(
		eq(syncBooks.deleted, false),
		eq(syncBooks.hideFromProfile, false),
		or(isNull(syncBooks.source), ne(syncBooks.source, "url")),
	) as SQL;
}

/** A snippet over the cap at read time (the text changed since sharing) is cut, never shown whole. */
export function cappedSnippet(text: string): string {
	const snippet = highlightSnippet(text);
	if (snippet.length <= PROFILE_HIGHLIGHT_MAX_CHARS) return snippet;
	return `${snippet.slice(0, PROFILE_HIGHLIGHT_MAX_CHARS - 1).trimEnd()}…`;
}

/** Title and author as the export shows them: a serial chapter is "Series · Ch. N" by the series author. */
export function attributionOf(row: {
	title: string;
	author: string | null;
	seriesId: string | null;
	chapterIndex: number | null;
	seriesTitle: string | null;
	seriesAuthor: string | null;
}): { title: string; author: string | null } {
	if (!row.seriesId) return { title: row.title, author: row.author };
	return {
		title: `${row.seriesTitle ?? "Unknown Series"} · Ch. ${(row.chapterIndex ?? 0) + 1}`,
		author: row.seriesAuthor,
	};
}

export const attributionColumns = {
	title: syncBooks.title,
	author: syncBooks.author,
	seriesId: syncBooks.seriesId,
	chapterIndex: syncBooks.chapterIndex,
	seriesTitle: syncSeries.title,
	seriesAuthor: syncSeries.author,
};

export function sharedContentOf(row: {
	highlightId: string;
	text: string | null;
	note: string | null;
	includeNote: boolean;
	isSpoiler: boolean;
}): SharedHighlightContent | null {
	if (row.text === null) return null;
	const snippet = cappedSnippet(row.text);
	if (!snippet) return null;
	return {
		highlightId: row.highlightId,
		snippet,
		note: row.includeNote && row.note?.trim() ? row.note : null,
		isSpoiler: row.isSpoiler,
	};
}

function toOwnShare(row: typeof socialProfileHighlight.$inferSelect): OwnHighlightShare {
	return {
		highlightId: row.highlightId,
		bookId: row.bookId,
		includeNote: row.includeNote,
		isSpoiler: row.isSpoiler,
		createdAt: row.createdAt.getTime(),
	};
}

function deleteHighlightEvents(exec: DbExecutor, userId: string, highlightIds: readonly string[]) {
	return exec
		.delete(socialFeedEvent)
		.where(
			and(
				eq(socialFeedEvent.actorId, userId),
				eq(socialFeedEvent.type, "highlight"),
				inArray(sql`${socialFeedEvent.payload}->>'highlightId'`, [...highlightIds]),
			),
		);
}

/**
 * Creates the share or updates its two options. The profile row is locked for
 * the transaction, so two shares at once cannot both slip under the per-book cap.
 */
export async function shareProfileHighlight(
	userId: string,
	input: ProfileHighlightShareBody,
	now = new Date(),
): Promise<OwnHighlightShare> {
	return db.transaction(async (tx) => {
		const [profile] = await tx
			.select()
			.from(socialProfile)
			.where(eq(socialProfile.userId, userId))
			.for("update");
		if (!profile?.handle) throw new SocialError("handle_required");
		if (await isSharingSuspended(userId, now, tx)) throw new SocialError("suspended");

		const [highlight] = await tx
			.select({ bookId: syncHighlights.bookId, text: syncHighlights.text })
			.from(syncHighlights)
			.where(
				and(
					eq(syncHighlights.userId, userId),
					eq(syncHighlights.highlightId, input.highlightId),
					eq(syncHighlights.deleted, false),
				),
			);
		if (!highlight) throw new SocialError("highlight_not_synced");
		if (highlight.text === null || !highlightSnippet(highlight.text)) {
			throw new SocialError("highlight_no_text");
		}
		if (highlightSnippet(highlight.text).length > PROFILE_HIGHLIGHT_MAX_CHARS) {
			throw new SocialError("too_long");
		}
		const [book] = await tx
			.select({ source: syncBooks.source })
			.from(syncBooks)
			.where(
				and(
					eq(syncBooks.userId, userId),
					eq(syncBooks.bookId, highlight.bookId),
					eq(syncBooks.deleted, false),
				),
			);
		if (!book || book.source === "url") throw new SocialError("not_shareable");

		const [existing] = await tx
			.select()
			.from(socialProfileHighlight)
			.where(
				and(
					eq(socialProfileHighlight.userId, userId),
					eq(socialProfileHighlight.highlightId, input.highlightId),
				),
			);
		if (existing?.takenDownAt) throw new SocialError("highlight_removed");
		if (existing) {
			const [row] = await tx
				.update(socialProfileHighlight)
				.set({ includeNote: input.includeNote, isSpoiler: input.isSpoiler, updatedAt: now })
				.where(
					and(
						eq(socialProfileHighlight.userId, userId),
						eq(socialProfileHighlight.highlightId, input.highlightId),
					),
				)
				.returning();
			if (!row) throw new Error("share update returned nothing");
			return toOwnShare(row);
		}

		const [onBook] = await tx
			.select({ n: count() })
			.from(socialProfileHighlight)
			.where(
				and(
					eq(socialProfileHighlight.userId, userId),
					eq(socialProfileHighlight.bookId, highlight.bookId),
					isNull(socialProfileHighlight.takenDownAt),
				),
			);
		if ((onBook?.n ?? 0) >= PROFILE_HIGHLIGHTS_PER_BOOK) throw new SocialError("book_limit");

		const [row] = await tx
			.insert(socialProfileHighlight)
			.values({
				userId,
				highlightId: input.highlightId,
				bookId: highlight.bookId,
				includeNote: input.includeNote,
				isSpoiler: input.isSpoiler,
				createdAt: now,
				updatedAt: now,
			})
			.returning();
		if (!row) throw new Error("share insert returned nothing");
		// Recorded only while it would reach friends, as for start and finish events.
		if (profile.visibility === "friends" && profile.feedEnabled && profile.showHighlights) {
			await tx
				.insert(socialFeedEvent)
				.values({
					actorId: userId,
					bookId: highlight.bookId,
					type: "highlight",
					payload: { highlightId: input.highlightId },
					createdAt: now,
				})
				.onConflictDoNothing();
		}
		return toOwnShare(row);
	});
}

/** Removes the share and its feed event; the highlight stays. Unknown ids change nothing. */
export async function unshareProfileHighlight(userId: string, highlightId: string): Promise<void> {
	await db.transaction(async (tx) => {
		await tx
			.delete(socialProfileHighlight)
			.where(
				and(
					eq(socialProfileHighlight.userId, userId),
					eq(socialProfileHighlight.highlightId, highlightId),
					isNull(socialProfileHighlight.takenDownAt),
				),
			);
		await deleteHighlightEvents(tx, userId, [highlightId]);
	});
}

export async function listOwnHighlightShares(userId: string): Promise<OwnHighlightShare[]> {
	const rows = await db
		.select()
		.from(socialProfileHighlight)
		.where(
			and(eq(socialProfileHighlight.userId, userId), isNull(socialProfileHighlight.takenDownAt)),
		)
		.orderBy(desc(socialProfileHighlight.createdAt));
	return rows.map(toOwnShare);
}

/**
 * Drops shares whose highlight or book is gone. A highlight tombstone is not
 * sticky, so without this a later push of the same id would bring the share back.
 */
export async function dropDeadProfileHighlights(tx: Tx, userId: string): Promise<void> {
	const removed = await tx
		.delete(socialProfileHighlight)
		.where(
			and(
				eq(socialProfileHighlight.userId, userId),
				isNull(socialProfileHighlight.takenDownAt),
				sql`NOT EXISTS (
					SELECT 1 FROM ${syncHighlights}
					JOIN ${syncBooks} ON ${syncBooks.userId} = ${syncHighlights.userId}
						AND ${syncBooks.bookId} = ${syncHighlights.bookId}
						AND ${syncBooks.deleted} = false
					WHERE ${syncHighlights.userId} = ${socialProfileHighlight.userId}
						AND ${syncHighlights.highlightId} = ${socialProfileHighlight.highlightId}
						AND ${syncHighlights.deleted} = false
				)`,
			),
		)
		.returning({ highlightId: socialProfileHighlight.highlightId });
	if (removed.length > 0) {
		await deleteHighlightEvents(
			tx,
			userId,
			removed.map((r) => r.highlightId),
		);
	}
}

/**
 * Every share of the user, for "Clear cloud data" and account deletion. Takedown
 * markers outlive a clear, or a re-pushed highlight could be shared again; only
 * account deletion (`withMarkers`) removes them.
 */
export async function purgeProfileHighlightsOf(
	tx: Tx,
	userId: string,
	{ withMarkers = false }: { withMarkers?: boolean } = {},
): Promise<void> {
	await tx
		.delete(socialProfileHighlight)
		.where(
			withMarkers
				? eq(socialProfileHighlight.userId, userId)
				: and(
						eq(socialProfileHighlight.userId, userId),
						isNull(socialProfileHighlight.takenDownAt),
					),
		);
	await tx
		.delete(socialFeedEvent)
		.where(and(eq(socialFeedEvent.actorId, userId), eq(socialFeedEvent.type, "highlight")));
}

/**
 * Hides one share after a takedown and keeps its row as a marker, so the same
 * highlight cannot be shared again. The private highlight stays.
 */
export async function takeDownProfileHighlight(
	tx: Tx,
	userId: string,
	highlightId: string,
	now = new Date(),
): Promise<void> {
	// The owner may have unshared before the decision: the marker is written anyway.
	const [highlight] = await tx
		.select({ bookId: syncHighlights.bookId })
		.from(syncHighlights)
		.where(and(eq(syncHighlights.userId, userId), eq(syncHighlights.highlightId, highlightId)));
	await tx
		.insert(socialProfileHighlight)
		.values({
			userId,
			highlightId,
			bookId: highlight?.bookId ?? "",
			createdAt: now,
			updatedAt: now,
			takenDownAt: now,
		})
		.onConflictDoUpdate({
			target: [socialProfileHighlight.userId, socialProfileHighlight.highlightId],
			set: { takenDownAt: now },
		});
	await deleteHighlightEvents(tx, userId, [highlightId]);
}

/** The newest shares a profile shows; the per-book cap alone does not bound the list. */
const PROFILE_HIGHLIGHTS_SHOWN = 100;

function liveShareRows(exec: DbExecutor, ownerId: string, highlightId?: string) {
	return exec
		.select({
			highlightId: socialProfileHighlight.highlightId,
			includeNote: socialProfileHighlight.includeNote,
			isSpoiler: socialProfileHighlight.isSpoiler,
			createdAt: socialProfileHighlight.createdAt,
			text: syncHighlights.text,
			note: syncHighlights.note,
			...attributionColumns,
		})
		.from(socialProfileHighlight)
		.innerJoin(
			syncHighlights,
			and(
				eq(syncHighlights.userId, socialProfileHighlight.userId),
				eq(syncHighlights.highlightId, socialProfileHighlight.highlightId),
				// A highlight moved to another book would otherwise escape that book's cap.
				eq(syncHighlights.bookId, socialProfileHighlight.bookId),
				eq(syncHighlights.deleted, false),
			),
		)
		.innerJoin(
			syncBooks,
			and(
				eq(syncBooks.userId, syncHighlights.userId),
				eq(syncBooks.bookId, syncHighlights.bookId),
				profileBookShown(),
			),
		)
		.leftJoin(
			syncSeries,
			and(eq(syncSeries.userId, syncBooks.userId), eq(syncSeries.seriesId, syncBooks.seriesId)),
		)
		.where(
			and(
				eq(socialProfileHighlight.userId, ownerId),
				isNull(socialProfileHighlight.takenDownAt),
				highlightId ? eq(socialProfileHighlight.highlightId, highlightId) : undefined,
			),
		)
		.orderBy(desc(socialProfileHighlight.createdAt), desc(socialProfileHighlight.highlightId))
		.limit(highlightId ? 1 : PROFILE_HIGHLIGHTS_SHOWN);
}

/** The owner's shared highlights as the profile shows them, newest first. Callers gate visibility. */
export async function profileHighlightsFor(
	exec: DbExecutor,
	ownerId: string,
	ownerZone: string | undefined,
): Promise<ProfileHighlight[]> {
	const rows = await liveShareRows(exec, ownerId);
	return rows.flatMap((row) => {
		const content = sharedContentOf(row);
		if (!content) return [];
		return [{ ...content, sharedOn: dayOf(row.createdAt, ownerZone), book: attributionOf(row) }];
	});
}

/**
 * One shared highlight as `viewerId` would see it on the owner's profile, or
 * null when they cannot: not friends, a block, a ban (both through
 * `areFriends`), the profile or the section hidden, a sharing suspension, or
 * the share, highlight or book gone.
 */
export async function visibleProfileHighlight(
	exec: DbExecutor,
	ownerId: string,
	highlightId: string,
	viewerId: string,
	now = new Date(),
): Promise<(SharedHighlightContent & { book: { title: string; author: string | null } }) | null> {
	if (!(await areFriends(exec, ownerId, viewerId, now))) return null;
	const [profile] = await exec
		.select({ visibility: socialProfile.visibility, showHighlights: socialProfile.showHighlights })
		.from(socialProfile)
		.where(eq(socialProfile.userId, ownerId));
	if (profile?.visibility !== "friends" || !profile.showHighlights) return null;
	if (await isSharingSuspended(ownerId, now, exec)) return null;
	const [row] = await liveShareRows(exec, ownerId, highlightId);
	const content = row ? sharedContentOf(row) : null;
	return row && content ? { ...content, book: attributionOf(row) } : null;
}

/** The share row and its highlight, live or not, for the admin queue. */
export async function profileHighlightState(
	exec: DbExecutor,
	ownerId: string,
	highlightId: string,
) {
	const [row] = await exec
		.select({
			text: syncHighlights.text,
			note: syncHighlights.note,
			deleted: syncHighlights.deleted,
			includeNote: socialProfileHighlight.includeNote,
			takenDownAt: socialProfileHighlight.takenDownAt,
		})
		.from(socialProfileHighlight)
		.leftJoin(
			syncHighlights,
			and(
				eq(syncHighlights.userId, socialProfileHighlight.userId),
				eq(syncHighlights.highlightId, socialProfileHighlight.highlightId),
			),
		)
		.where(
			and(
				eq(socialProfileHighlight.userId, ownerId),
				eq(socialProfileHighlight.highlightId, highlightId),
			),
		);
	return row ?? null;
}
