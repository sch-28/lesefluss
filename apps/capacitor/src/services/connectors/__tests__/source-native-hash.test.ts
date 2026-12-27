import { beforeEach, describe, expect, it, vi } from "vitest";

const hash = vi.hoisted(() => ({
	answer: {
		status: 206,
		contentRange: "bytes 0-99/100",
		sha256: "ab".repeat(32),
		bytesRead: 100,
		overflow: false,
		body: "",
	},
	calls: [] as Array<{ url: string; headers: Record<string, string>; total: number }>,
}));

vi.mock("../connector-http", async (original) => ({
	...(await original<typeof import("../connector-http")>()),
	hashesNatively: true,
	connectorHashFile: vi.fn(
		async (req: { url: string; headers: Record<string, string>; total: number }) => {
			hash.calls.push(req);
			return hash.answer;
		},
	),
}));

const { s3Source } = await import("../s3-source");
const { opdsSource } = await import("../opds-source");

const s3 = s3Source("c1", {
	kind: "s3",
	endpoint: "https://acc.r2.cloudflarestorage.com",
	region: "auto",
	bucket: "comics",
	prefix: "marvel/",
	pathStyle: false,
	accessKeyId: "AKIDEXAMPLE",
	secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
	plainHttpConfirmed: false,
});
const opds = opdsSource("c2", {
	kind: "opds",
	catalogUrl: "https://komga.example/opds/v1.2/catalog",
	username: "jan",
	password: "hunter2-long",
	plainHttpConfirmed: false,
});
const opdsFile = "https://komga.example/opds/v1.2/books/2/file/Saga%20002.cbz";

beforeEach(() => {
	hash.calls = [];
	hash.answer = { ...hash.answer, status: 206 };
});

describe("storage sources hash on Android (LESE-425)", () => {
	it("S3 hashes an object of the connection's folder, signing each request", async () => {
		const answer = await s3.hashFile?.("marvel/a.cbz", { total: 100 });
		expect(answer?.sha256).toBe("ab".repeat(32));
		await s3.hashFile?.("marvel/a.cbz", { total: 100 });
		expect(hash.calls).toHaveLength(2);
		expect(hash.calls[0].url).toContain("marvel/a.cbz");
		expect(hash.calls[0].headers.authorization).toMatch(/^AWS4-HMAC-SHA256 /);
		expect(hash.calls[0].total).toBe(100);
	});

	it("S3 refuses an object outside the connection's folder before any request", async () => {
		for (const href of ["dc/batman.cbz", "marvel/../dc/batman.cbz"])
			await expect(s3.hashFile?.(href, { total: 100 })).rejects.toThrow("SOURCE_REFUSED");
		expect(hash.calls).toHaveLength(0);
	});

	it("S3 names a refused read by its status", async () => {
		hash.answer = { ...hash.answer, status: 403 };
		await expect(s3.hashFile?.("marvel/a.cbz", { total: 100 })).rejects.toThrow(/^SOURCE_/);
	});

	it("OPDS hashes a file of its catalog with the catalog's login", async () => {
		await opds.hashFile?.(opdsFile, { total: 100 });
		expect(hash.calls[0].url).toBe(opdsFile);
		expect(hash.calls[0].headers.authorization).toMatch(/^Basic /);
	});

	it("OPDS refuses a file of another site before any request", async () => {
		await expect(
			opds.hashFile?.("https://elsewhere.example/a.cbz", { total: 100 }),
		).rejects.toThrow("SOURCE_REFUSED");
		expect(hash.calls).toHaveLength(0);
	});

	it("OPDS names a refused read by its status", async () => {
		hash.answer = { ...hash.answer, status: 401 };
		await expect(opds.hashFile?.(opdsFile, { total: 100 })).rejects.toThrow(/^SOURCE_/);
	});
});
