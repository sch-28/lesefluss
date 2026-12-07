import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorRow } from "../../db/schema";

const rows = new Map<string, ConnectorRow>();

vi.mock("../../db/queries", () => ({
	queries: {
		getConnectors: vi.fn(async () => [...rows.values()].filter((r) => !r.deleted)),
		getAllConnectorsForSync: vi.fn(async () => [...rows.values()]),
		putConnector: vi.fn(async (row: ConnectorRow) => {
			rows.set(row.id, row);
		}),
		tombstoneConnector: vi.fn(),
	},
}));

vi.stubEnv("VITE_WEB_BUILD", "true");
const { forgetConnectionKeys, listConnections, saveConnection, testConnection } = await import(
	"../connections"
);

const s3 = {
	kind: "s3" as const,
	endpoint: "https://acc.r2.cloudflarestorage.com",
	region: "auto",
	bucket: "comics",
	prefix: "",
	pathStyle: false,
	accessKeyId: "AKIDEXAMPLE",
	secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
	plainHttpConfirmed: false,
};

const keysIn = (area: Storage) => JSON.stringify({ ...area });

beforeEach(() => {
	rows.clear();
	sessionStorage.clear();
	localStorage.clear();
});

describe("a connection saved in the web app (LESE-270.7)", () => {
	it("keeps its keys for the tab only by default", async () => {
		const row = await saveConnection({ config: s3, label: "" });
		expect(keysIn(sessionStorage)).toContain("EXAMPLEKEY");
		expect(keysIn(localStorage)).not.toContain("EXAMPLEKEY");
		expect(await listConnections()).toEqual([
			expect.objectContaining({ id: row.id, connectedHere: true, keysRemembered: false }),
		]);
	});

	it("remembers them on this browser only when asked, and forgets them", async () => {
		const row = await saveConnection({ config: s3, label: "", remember: true });
		expect(keysIn(localStorage)).toContain("EXAMPLEKEY");
		expect((await listConnections())[0]).toMatchObject({ keysRemembered: true });
		await forgetConnectionKeys(row.id);
		expect(keysIn(localStorage) + keysIn(sessionStorage)).not.toContain("EXAMPLEKEY");
		expect((await listConnections())[0]).toMatchObject({ connectedHere: false });
	});

	it("refuses a host outside the list before any request", async () => {
		const fetch = vi.fn();
		vi.stubGlobal("fetch", fetch);
		expect(await testConnection({ ...s3, endpoint: "https://minio.example" })).toMatchObject({
			ok: false,
			detail: /Android and desktop apps/,
		});
		expect(fetch).not.toHaveBeenCalled();
		vi.unstubAllGlobals();
	});
});
