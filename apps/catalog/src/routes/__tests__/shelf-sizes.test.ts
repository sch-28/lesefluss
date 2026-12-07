import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const execute = vi.hoisted(() => vi.fn());
vi.mock("../../db/index.js", () => ({ db: { execute } }));

const dialect = new PgDialect();
const limits = () =>
	execute.mock.calls.map(([query]) => {
		const { sql, params } = dialect.sqlToQuery(query as SQL);
		const limit = /LIMIT \$(\d+)\s*$/.exec(sql.trim());
		return limit ? params[Number(limit[1]) - 1] : null;
	});

beforeEach(() => {
	execute.mockReset();
	execute.mockResolvedValue({ rows: [] });
});

describe("shelf sizes", () => {
	it("fills every limited landing shelf, the genre rows too, with twelve books", async () => {
		const { landingRoute } = await import("../landing.js");
		const res = await landingRoute.request("/?lang=en");
		expect(res.status).toBe(200);
		const limited = limits().filter((limit) => limit !== null);
		// featured, most read, recently added and the three genres of the day; classics is a fixed list
		expect(limited).toEqual([12, 12, 12, 12, 12, 12]);
	});

	it("returns twelve random picks unless asked for another count", async () => {
		const { shelvesRoute } = await import("../shelves.js");
		const res = await shelvesRoute.request("/random?lang=en");
		expect(((await res.json()) as { count: number }).count).toBe(12);
		expect(limits()).toEqual([12]);
	});
});
