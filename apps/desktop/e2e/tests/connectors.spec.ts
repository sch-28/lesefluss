import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { appWindow, closeApp, type LaunchedApp, launchApp } from "../helpers/launch";

const SECRET = "wJalrXUtnFEMI-K7MDENG-bPxRfiCYEXAMPLEKEY";
const FILE = new Uint8Array(Array.from({ length: 64 }, (_, i) => i));
const LISTING = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult><Name>books</Name><KeyCount>1</KeyCount>
<Contents><Key>comics/a.cbz</Key><Size>64</Size></Contents></ListBucketResult>`;

type Seen = { url: string; authorization: string; range: string };

/** A stand-in S3 on the loopback, over plain http, as a NAS would be. */
async function mockS3(port: number): Promise<{ server: Server; seen: Seen[] }> {
	const seen: Seen[] = [];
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
			res.writeHead(302, { location: `http://127.0.0.1:${port + 1}/books/comics/a.cbz` }).end();
		} else res.writeHead(404).end();
	});
	await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
	return { server, seen };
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
	const port = 3556;
	const s3 = await mockS3(port);
	const other = await mockS3(port + 1);
	servers = [s3.server, other.server];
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
		`http://127.0.0.1:${port + 1}/books/comics/a.cbz`,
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
