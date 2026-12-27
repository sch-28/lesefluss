// Serves one deterministic synthetic file under several names with HTTP Range,
// and counts the bytes it delivered: `/stats`, `/reset`, `/sha256`.
// node scripts/perf-fingerprint/server.mjs [--port 5541] [--mb 300] [--files 4]
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { flag } from "./device.mjs";

const port = Number(flag("port") ?? 5541);
const mb = Number(flag("mb") ?? 300);
const files = Number(flag("files") ?? 4);

const dir = join(dirname(fileURLToPath(import.meta.url)), "../../.perf/fingerprint");
const path = join(dir, `synthetic-${mb}mb.bin`);
const size = mb * 1024 * 1024 + 3;

/** xorshift32 blocks, each stamped with its index, so no two MiB are alike. */
function generate() {
	mkdirSync(dir, { recursive: true });
	const chunks = [];
	let state = 0x9e3779b9;
	for (let block = 0; block * 1024 * 1024 < size; block++) {
		const length = Math.min(1024 * 1024, size - block * 1024 * 1024);
		const bytes = Buffer.alloc(length);
		for (let i = 0; i + 4 <= length; i += 4) {
			state ^= state << 13;
			state ^= state >>> 17;
			state ^= state << 5;
			bytes.writeUInt32LE(state >>> 0, i);
		}
		if (length >= 24) bytes.writeUInt32LE(block, 16);
		chunks.push(bytes);
	}
	Buffer.from("%PDF-1.7\n").copy(chunks[0]);
	writeFileSync(path, Buffer.concat(chunks));
}

if (!existsSync(path) || statSync(path).size !== size) generate();
const sha256 = await new Promise((resolve, reject) => {
	const hash = createHash("sha256");
	createReadStream(path)
		.on("data", (data) => hash.update(data))
		.on("end", () => resolve(hash.digest("hex")))
		.on("error", reject);
});
const names = Array.from({ length: files }, (_, i) => `f${i + 1}.pdf`);

let stats = { bytes: 0, requests: 0, ranged: 0 };

function json(res, body) {
	res.writeHead(200, { "Content-Type": "application/json" });
	res.end(JSON.stringify(body));
}

createServer((req, res) => {
	const url = new URL(req.url ?? "/", "http://localhost");
	const name = url.pathname.slice(1);
	if (name === "stats") return json(res, stats);
	if (name === "reset") {
		stats = { bytes: 0, requests: 0, ranged: 0 };
		return json(res, stats);
	}
	if (name === "sha256") return json(res, { sha256, size, names });
	if (!names.includes(name)) {
		res.writeHead(404);
		return res.end();
	}
	stats.requests++;
	const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
	let start = 0;
	let end = size - 1;
	if (range) {
		start = Number(range[1]);
		end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
		if (start >= size || end < start) {
			res.writeHead(416, { "Content-Range": `bytes */${size}` });
			return res.end();
		}
		stats.ranged++;
	}
	const headers = {
		"Content-Type": "application/pdf",
		"Content-Length": String(end - start + 1),
		"Accept-Ranges": "bytes",
	};
	if (range) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
	res.writeHead(range ? 206 : 200, headers);
	if (req.method === "HEAD") return res.end();
	const stream = createReadStream(path, { start, end });
	stream.on("data", (data) => {
		stats.bytes += data.length;
	});
	stream.pipe(res);
	req.on("close", () => stream.destroy());
}).listen(port, () => {
	console.log(JSON.stringify({ port, path, size, sha256, names }));
});
