import { asc, eq, inArray, sql } from "drizzle-orm";
import { serverNow } from "../../sync/server-clock";
import { db } from "../index";
import { type ConnectorRow, connectors } from "../schema";

// 8 bound columns per row stays well under SQLite's 999 parameters.
const CHUNK_SIZE = 100;

export async function getConnectors(): Promise<ConnectorRow[]> {
	return db
		.select()
		.from(connectors)
		.where(eq(connectors.deleted, false))
		.orderBy(asc(connectors.createdAt), asc(connectors.id));
}

/** Adds the connection, or replaces this device's view of it when it is set up again here. */
export async function putConnector(row: ConnectorRow): Promise<void> {
	await db
		.insert(connectors)
		.values(row)
		.onConflictDoUpdate({
			target: connectors.id,
			set: {
				label: row.label,
				displayHost: row.displayHost,
				plainHttp: row.plainHttp,
				deleted: row.deleted,
				updatedAt: row.updatedAt,
			},
		});
}

/** Tombstoned rather than deleted, so the removal reaches the other devices. */
export async function tombstoneConnector(id: string, now = serverNow()): Promise<void> {
	await db.update(connectors).set({ deleted: true, updatedAt: now }).where(eq(connectors.id, id));
}

/** Tombstones included: a push always resends them so deletes reach the server. */
export async function getAllConnectorsForSync(): Promise<ConnectorRow[]> {
	return db.select().from(connectors);
}

/** Last-write-wins on `updatedAt`. */
export async function upsertConnectors(rows: ConnectorRow[]): Promise<void> {
	for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
		await db
			.insert(connectors)
			.values(rows.slice(i, i + CHUNK_SIZE))
			.onConflictDoUpdate({
				target: connectors.id,
				set: {
					kind: sql`excluded.kind`,
					label: sql`excluded.label`,
					displayHost: sql`excluded.display_host`,
					plainHttp: sql`excluded.plain_http`,
					deleted: sql`excluded.deleted`,
					createdAt: sql`excluded.created_at`,
					updatedAt: sql`excluded.updated_at`,
				},
				where: sql`${connectors.updatedAt} < excluded.updated_at`,
			});
	}
}

export async function hardDeleteConnectors(ids: string[]): Promise<void> {
	for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
		await db.delete(connectors).where(inArray(connectors.id, ids.slice(i, i + CHUNK_SIZE)));
	}
}
