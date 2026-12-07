import { asc, eq, inArray, sql } from "drizzle-orm";
import { serverNow } from "../../sync/server-clock";
import { db } from "../index";
import { type ConnectorRow, connectors } from "../schema";

// Every column is bound per row; old Android SQLite caps a statement at 999 parameters.
export const CHUNK_SIZE = 90;

export async function getConnectors(): Promise<ConnectorRow[]> {
	return db
		.select()
		.from(connectors)
		.where(eq(connectors.deleted, false))
		.orderBy(asc(connectors.createdAt), asc(connectors.id));
}

/**
 * Adds the connection, or replaces this device's view of it when it is set up
 * again here. Who shared it is set once and kept.
 */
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
				...SHARED_ONCE,
			},
		});
}

function sharedOnce(column: "shared_by" | "shared_by_connector_id" | "shared_by_name") {
	return sql.raw(
		`CASE WHEN connectors.shared_by IS NULL THEN excluded.${column} ELSE connectors.${column} END`,
	);
}

const SHARED_ONCE = {
	sharedBy: sharedOnce("shared_by"),
	sharedByConnectorId: sharedOnce("shared_by_connector_id"),
	sharedByName: sharedOnce("shared_by_name"),
};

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
					...SHARED_ONCE,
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
