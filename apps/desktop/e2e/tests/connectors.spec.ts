import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { appWindow, closeApp, type LaunchedApp, launchApp } from "../helpers/launch";

const SECRET = "wJalrXUtnFEMI-K7MDENG-bPxRfiCYEXAMPLEKEY";
const FILE = new Uint8Array(Array.from({ length: 64 }, (_, i) => i));
const LISTING = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult><Name>books</Name><KeyCount>1</KeyCount>
<Contents><Key>comics/a.cbz</Key><Size>64</Size></Contents></ListBucketResult>`;

type Seen = { url: string; authorization: string; range: string };

type MockS3 = { server: Server; seen: Seen[]; port: number; redirectTo: number };

/** A stand-in S3 on the loopback, over plain http, as a NAS would be, on a free port. */
async function mockS3(): Promise<MockS3> {
	const seen: Seen[] = [];
	const mock = { seen, port: 0, redirectTo: 0 } as MockS3;
	const server = createServer((req: IncomingMessage, res) => {
		seen.push({
			url: req.url ?? "",
			authorization: String(req.headers.authorization ?? ""),
			range: String(req.headers.range ?? ""),
		});
		const url = new URL(req.url ?? "/", "http://x");
		if (url.pathname === "/books" && url.searchParams.get("list-type") === "2") {
			res.writeHead(200, { "content-type": "application/xml" }).end(LISTING);
		} else if (url.pathname === "/books/comics/a.cbz") {
			const match = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers.range ?? ""));
			if (!match) return res.writeHead(200).end(FILE);
			const [start, end] = [Number(match[1]), Number(match[2])];
			res
				.writeHead(206, { "content-range": `bytes ${start}-${end}/${FILE.length}` })
				.end(FILE.subarray(start, end + 1));
		} else if (url.pathname === "/books/comics/moved.cbz") {
			res
				.writeHead(302, { location: `http://127.0.0.1:${mock.redirectTo}/books/comics/a.cbz` })
				.end();
		} else res.writeHead(404).end();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	mock.server = server;
	mock.port = (server.address() as AddressInfo).port;
	return mock;
}

const CONFIG = (port: number) => ({
	kind: "s3",
	endpoint: `http://127.0.0.1:${port}`,
	region: "auto",
	bucket: "books",
	prefix: "comics",
	pathStyle: true,
	accessKeyId: "AKIDEXAMPLE",
	secretAccessKey: SECRET,
	plainHttpConfirmed: true,
});

type Bridge = {
	connectors: {
		save(id: string, config: unknown): Promise<void>;
		get(id: string): Promise<unknown>;
		open(call: unknown): Promise<{ status: number; location: string | null; hasBody: boolean }>;
		read(stream: string): Promise<Uint8Array | null>;
	};
	secrets: { get(key: string): Promise<string | null> };
};

/** One request through the shell, read to its end; the error's message when main refused it. */
function request(page: Page, call: Record<string, unknown>) {
	return page.evaluate(async (call) => {
		const shell = (window as unknown as { __LESEFLUSS_DESKTOP__: Bridge }).__LESEFLUSS_DESKTOP__;
		try {
			const head = await shell.connectors.open({
				connection: { id: "e2e1" },
				method: "GET",
				kind: "text",
				accept: null,
				range: null,
				maxBytes: 100_000,
				...call,
			});
			const bytes: number[] = [];
			if (head.hasBody) {
				for (;;) {
					const chunk = await shell.connectors.read(call.stream as string);
					if (!chunk) break;
					bytes.push(...chunk);
				}
			}
			return { status: head.status, location: head.location, bytes, error: null };
		} catch (err) {
			return { status: 0, location: null, bytes: [], error: String((err as Error).message) };
		}
	}, call);
}

let launched: LaunchedApp | undefined;
let servers: Server[] = [];
test.afterEach(async () => {
	await closeApp(launched);
	launched = undefined;
	for (const server of servers) server.close();
	servers = [];
});

test("the shell reaches a saved S3 connection, signs in main, and refuses everything else", async () => {
	const s3 = await mockS3();
	const other = await mockS3();
	s3.redirectTo = other.port;
	servers = [s3.server, other.server];
	const port = s3.port;
	launched = await launchApp();
	const page = await appWindow(launched.app);

	const held = await page.evaluate(
		async ([config]) => {
			const shell = (window as unknown as { __LESEFLUSS_DESKTOP__: Bridge }).__LESEFLUSS_DESKTOP__;
			await shell.connectors.save("e2e1", config);
			const secretsChannel = await shell.secrets
				.get("connector-config:e2e1")
				.then(() => "read")
				.catch(() => "refused");
			return { held: await shell.connectors.get("e2e1"), secretsChannel };
		},
		[CONFIG(port)],
	);
	expect(JSON.stringify(held.held)).not.toContain(SECRET);
	expect(held.held).toMatchObject({ bucket: "books", secretAccessKey: "", accessKeyId: "" });
	expect(held.secretsChannel).toBe("refused");
	const stored = readFileSync(path.join(launched.userDataDir, "connectors.json"), "utf8");
	expect(stored).not.toContain(SECRET);

	const listing = await request(page, {
		stream: "list",
		url: `http://127.0.0.1:${port}/books?list-type=2&prefix=comics%2F`,
	});
	expect(listing.error).toBeNull();
	expect(new TextDecoder().decode(new Uint8Array(listing.bytes))).toContain("comics/a.cbz");
	expect(s3.seen[0].authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//);

	const range = await request(page, {
		stream: "range",
		url: `http://127.0.0.1:${port}/books/comics/a.cbz`,
		kind: "bytes",
		range: { offset: 8, length: 4 },
		maxBytes: 5,
	});
	expect(range.status).toBe(206);
	expect(range.bytes).toEqual([8, 9, 10, 11]);

	const moved = await request(page, {
		stream: "moved",
		url: `http://127.0.0.1:${port}/books/comics/moved.cbz`,
		kind: "file",
	});
	expect(moved.status).toBe(302);

	for (const url of [
		`http://127.0.0.1:${other.port}/books/comics/a.cbz`,
		`http://localhost:${port}/books/comics/a.cbz`,
		`http://127.0.0.1:${port}/books/private/a.cbz`,
		`http://u:p@127.0.0.1:${port}/books/comics/a.cbz`,
	]) {
		const refused = await request(page, { stream: "refused", url, kind: "file" });
		expect(refused.error).toContain("E_CONNECTOR_REFUSED");
	}
	const post = await request(page, {
		stream: "post",
		url: `http://127.0.0.1:${port}/books/comics/a.cbz`,
		method: "POST",
	});
	expect(post.error).toContain("E_CONNECTOR_REFUSED");

	expect(s3.seen).toHaveLength(3);
	expect(other.seen).toHaveLength(0);
});

test("keys stay with their address: moving a connection without new keys leaves it to be set up again", async () => {
	const s3 = await mockS3();
	const other = await mockS3();
	servers = [s3.server, other.server];
	launched = await launchApp();
	const page = await appWindow(launched.app);

	const after = await page.evaluate(
		async ([config, moved]) => {
			const shell = (window as unknown as { __LESEFLUSS_DESKTOP__: Bridge }).__LESEFLUSS_DESKTOP__;
			await shell.connectors.save("e2e1", config);
			await shell.connectors.save("e2e1", config);
			const sameAddress = await shell.connectors.get("e2e1");
			const save = await shell.connectors
				.save("e2e1", moved)
				.then(() => "saved")
				.catch((err: Error) => err.message);
			return { sameAddress, save, held: await shell.connectors.get("e2e1") };
		},
		[CONFIG(s3.port), { ...CONFIG(other.port), accessKeyId: "", secretAccessKey: "" }] as const,
	);
	expect(after.sameAddress).toMatchObject({ endpoint: `http://127.0.0.1:${s3.port}` });
	expect(after.save).toContain("E_CONNECTOR_CONFIG");
	expect(after.held).toBeNull();
	expect(readFileSync(path.join(launched.userDataDir, "connectors.json"), "utf8")).not.toContain(
		SECRET,
	);

	for (const port of [s3.port, other.port]) {
		const refused = await request(page, {
			stream: `after-move-${port}`,
			url: `http://127.0.0.1:${port}/books?list-type=2&prefix=comics%2F`,
		});
		expect(refused.error).toContain("E_CONNECTOR_REFUSED");
	}
	expect(s3.seen).toHaveLength(0);
	expect(other.seen).toHaveLength(0);
});

test("a connection saved by host name is resolved and reached through main's checked lookup", async () => {
	const s3 = await mockS3();
	servers = [s3.server];
	launched = await launchApp();
	const page = await appWindow(launched.app);
	const byName = { ...CONFIG(s3.port), endpoint: `http://localhost:${s3.port}` };
	await page.evaluate(async (config) => {
		const shell = (window as unknown as { __LESEFLUSS_DESKTOP__: Bridge }).__LESEFLUSS_DESKTOP__;
		await shell.connectors.save("e2e1", config);
	}, byName);

	const listing = await request(page, {
		stream: "by-name",
		url: `http://localhost:${s3.port}/books?list-type=2&prefix=comics%2F`,
	});
	expect(listing.error).toBeNull();
	expect(new TextDecoder().decode(new Uint8Array(listing.bytes))).toContain("comics/a.cbz");
	expect(s3.seen).toHaveLength(1);
});
