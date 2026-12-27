// Fills a test device's library with copies of its books that have a cover, so
// the collection is long enough to scroll. Needs host sqlite3; local rows only.
// node scripts/perf-fingerprint/seed.mjs --device emulator-5554 [--books 240]
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deviceArg, flag } from "./device.mjs";

const device = deviceArg();
const books = Number(flag("books") ?? 240);
const pkg = "app.lesefluss";
const remote = `/data/data/${pkg}/databases/leseflussSQLite.db`;
const dir = join(dirname(fileURLToPath(import.meta.url)), "../../.perf/fingerprint");
const local = join(dir, "seed.db");
mkdirSync(dir, { recursive: true });

const adb = (...args) => execFileSync("adb", ["-s", device, ...args], { maxBuffer: 1 << 30 });
adb("shell", "am", "force-stop", pkg);
writeFileSync(local, adb("exec-out", `run-as ${pkg} cat ${remote}`));
const sql = (query) => execFileSync("sqlite3", [local, query]).toString().trim();

const covered = sql(
	"select b.id from books b join book_content c on c.book_id = b.id where c.cover_image is not null and b.id not like 'perf-%'",
).split("\n");
if (!covered[0]) throw new Error("No book with a cover to copy: import one first.");
const columns = (table) =>
	sql(`select group_concat(name) from pragma_table_info('${table}')`).split(",");
const copy = (table, key, from, to) => {
	const cols = columns(table);
	const values = cols.map((c) => (c === key ? `'${to}'` : c === "title" ? `title || ' ${to}'` : c));
	return `insert or replace into ${table} (${cols.join(",")}) select ${values.join(",")} from ${table} where ${key} = '${from}';`;
};
const statements = ["begin;"];
for (let i = 0; i < books; i++) {
	const from = covered[i % covered.length];
	const to = `perf-${String(i).padStart(4, "0")}`;
	statements.push(copy("books", "id", from, to), copy("book_content", "book_id", from, to));
}
statements.push("commit;");
execFileSync("sqlite3", [local], { input: statements.join("\n") });
console.log(sql("select count(*) from books where deleted = 0"), "books");

adb("push", local, "/data/local/tmp/perf-seed.db");
adb("shell", `run-as ${pkg} sh -c 'cat > ${remote}' < /data/local/tmp/perf-seed.db`);
adb("shell", "rm", "/data/local/tmp/perf-seed.db");
