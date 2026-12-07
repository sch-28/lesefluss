import { and, eq } from "drizzle-orm";
import { db } from "../index";
import { ownPositionRevisions } from "../schema";

export async function insertOwnRevision(bookId: string, rev: number): Promise<void> {
	await db.insert(ownPositionRevisions).values({ bookId, rev }).onConflictDoNothing();
}

export async function deleteOwnRevision(bookId: string, rev: number): Promise<void> {
	await db
		.delete(ownPositionRevisions)
		.where(and(eq(ownPositionRevisions.bookId, bookId), eq(ownPositionRevisions.rev, rev)));
}

/** Every stored revision, oldest first per book. */
export async function getOwnRevisions(): Promise<{ bookId: string; rev: number }[]> {
	return db
		.select({ bookId: ownPositionRevisions.bookId, rev: ownPositionRevisions.rev })
		.from(ownPositionRevisions)
		.orderBy(ownPositionRevisions.bookId, ownPositionRevisions.rev);
}
