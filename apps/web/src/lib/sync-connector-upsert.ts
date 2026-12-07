import type { SyncConnector } from "@lesefluss/core";
import { sql } from "drizzle-orm";
import type { DbExecutor } from "~/db";
import { type NewSyncConnector, syncConnectors } from "~/db/schema";

/**
 * Last-write-wins upsert of pushed connections, with the wishlist rules: a
 * tombstone is final, and a connection is never tombstoned for being absent
 * from a push. The push is capped at CONNECTORS_PUSH_MAX, so one insert does.
 * Who shared a connection is written once, together, by the first push that
 * carries it: a build that does not know the fields, or a label edit, keeps it.
 */
export async function upsertSyncConnectors(
	exec: DbExecutor,
	userId: string,
	connectors: SyncConnector[],
): Promise<void> {
	const byId = new Map<string, SyncConnector>();
	for (const c of connectors) {
		const seen = byId.get(c.connectorId);
		if (!seen || c.deleted || (!seen.deleted && c.updatedAt > seen.updatedAt)) {
			byId.set(c.connectorId, c);
		}
	}
	if (byId.size === 0) return;
	await exec
		.insert(syncConnectors)
		.values([...byId.values()].map((c) => connectorInsertValues(userId, c)))
		.onConflictDoUpdate({
			target: [syncConnectors.userId, syncConnectors.connectorId],
			set: {
				kind: sql`excluded.kind`,
				label: sql`excluded.label`,
				displayHost: sql`excluded.display_host`,
				plainHttp: sql`excluded.plain_http`,
				deleted: sql`excluded.deleted`,
				sharedBy: sharedOnce("shared_by"),
				sharedByConnectorId: sharedOnce("shared_by_connector_id"),
				sharedByName: sharedOnce("shared_by_name"),
				createdAt: sql`excluded.created_at`,
				updatedAt: sql`GREATEST(excluded.updated_at, sync_connectors.updated_at)`,
			},
			setWhere: sql`sync_connectors.deleted = false AND (excluded.deleted OR excluded.updated_at > sync_connectors.updated_at)`,
		});
}

function sharedOnce(column: "shared_by" | "shared_by_connector_id" | "shared_by_name") {
	return sql.raw(
		`CASE WHEN sync_connectors.shared_by IS NULL THEN excluded.${column} ELSE sync_connectors.${column} END`,
	);
}

function connectorInsertValues(userId: string, c: SyncConnector): NewSyncConnector {
	return {
		userId,
		connectorId: c.connectorId,
		kind: c.kind,
		label: c.label,
		displayHost: c.displayHost,
		plainHttp: c.plainHttp,
		deleted: c.deleted,
		createdAt: new Date(c.createdAt),
		updatedAt: new Date(c.updatedAt),
		...(c.sharedBy && c.sharedByConnectorId
			? {
					sharedBy: c.sharedBy,
					sharedByConnectorId: c.sharedByConnectorId,
					sharedByName: c.sharedByName || null,
				}
			: {}),
	};
}
