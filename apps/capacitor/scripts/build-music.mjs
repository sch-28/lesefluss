// Builds the piano pieces (LESE-435.2): `node scripts/build-music.mjs`
// reads the pinned originals from tmp/piano-originals/ (a missing one is downloaded once), and
// writes the served files and a plain preview of each to tmp/piano-encoded/ and the signed-off
// candidates to src/services/ambience/pieces.json. Needs ffmpeg with libmp3lame; the same ffmpeg
// version gives the same bytes. No audio goes into git from here: apps/catalog/music/README.md.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bytes, decode, encodeMp3, limitLoop, RATE, RAW, run } from "./build-ambience-loops.mjs";
import { buildPiece, MARGIN_SECONDS } from "./piano-segments.mjs";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ORIGINALS = path.join(APP, "tmp/piano-originals");
const OUT = path.join(APP, "tmp/piano-encoded");
const MANIFEST = path.join(APP, "src/services/ambience/pieces.json");
export const EVIDENCE = path.join(APP, "../catalog/music-evidence");

/** The app offers no piece while this is true: set it to false once the user has signed them off. */
const DRAFT = true;

/** The loudness of the ambient sounds, so both sit at the same level in a mix. */
export const LIMITS = { lufs: -26, lufsTolerance: 1, truePeakDb: -6, rangeLu: 13 };

/** Levels are of the levelled piece. A first note is louder than -50 dBFS in every recording. */
const TRIM = { startDb: -50, leadIn: 0.5, endDb: -60, fadeOut: 2 };
const WINDOW = 0.02;

/** The one setting for every piece over the range limit; a piece that needs more is dropped. */
const COMPRESSOR = { threshold: "-34dB", ratio: 2, attack: 100, release: 1500, knee: 8 };

const CC0 = {
	licence: "CC0 1.0",
	licenceUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
};
const CC_BY_3 = {
	licence: "CC BY 3.0",
	licenceUrl: "https://creativecommons.org/licenses/by/3.0/",
};
const PD_AUTHOR = {
	licence: "Public domain (released by Musopen)",
	licenceUrl: "https://commons.wikimedia.org/wiki/Template:PD-author",
};
const COMMONS = "https://commons.wikimedia.org/wiki/File:";
const UPLOADS = "https://upload.wikimedia.org/wikipedia/commons";

/** `pending` pieces are encoded for listening and never reach the manifest. */
export const PIECES = [
	{
		id: "bach-prelude-c-major",
		composer: "Johann Sebastian Bach",
		title: "Prelude in C major, BWV 846",
		performer: "Kimiko Ishizaka",
		...CC0,
		page: "https://archive.org/details/bach-well-tempered-clavier-book-1",
		original: "prelude-bwv846.flac",
		download:
			"https://archive.org/download/bach-well-tempered-clavier-book-1/Kimiko%20Ishizaka%20-%20Bach-%20Well-Tempered%20Clavier%2C%20Book%201%20-%2001%20Prelude%20No.%201%20in%20C%20major%2C%20BWV%20846.flac",
		sha256: "72322c98973c0d29585600b58c2a39e187050c4068007b7f345f61f90040746a",
	},
	{
		id: "bach-goldberg-aria",
		composer: "Johann Sebastian Bach",
		title: "Goldberg Variations, BWV 988: Aria",
		performer: "Kimiko Ishizaka",
		...CC0,
		page: "https://archive.org/details/OpenGoldbergVariations",
		original: "goldberg-aria.flac",
		download:
			"https://archive.org/download/OpenGoldbergVariations/Kimiko%20Ishizaka%20-%20J.S.%20Bach-%20-Open-%20Goldberg%20Variations%2C%20BWV%20988%20%28Piano%29%20-%2001%20Aria.flac",
		sha256: "ea6b2443f39a017ca9ca7306287a02c0e6df078c711b0a5dbe33adcb2784d89f",
	},
	{
		id: "beethoven-moonlight-1",
		composer: "Ludwig van Beethoven",
		title: "Moonlight Sonata, Op. 27 No. 2: I. Adagio sostenuto",
		performer: "Paul Pitman",
		publisher: "Musopen",
		...PD_AUTHOR,
		page: `${COMMONS}Ludwig_van_Beethoven_-_sonata_no._14_in_c_sharp_minor_%27moonlight%27,_op._27_no._2_-_i._adagio_sostenuto.ogg`,
		original: "moonlight-1.ogg",
		download: `${UPLOADS}/4/48/Ludwig_van_Beethoven_-_sonata_no._14_in_c_sharp_minor_%27moonlight%27%2C_op._27_no._2_-_i._adagio_sostenuto.ogg`,
		sha256: "035a31b8d67de4b0574110592a6f8ce2f6e51dfc7f884e16f918e47e327d7d66",
	},
	{
		id: "satie-gymnopedie-1",
		composer: "Erik Satie",
		title: "Gymnopédie No. 1",
		performer: "Robin Alciatore",
		publisher: "Musopen",
		...PD_AUTHOR,
		page: `${COMMONS}Erik_Satie_-_gymnopedies_-_la_1_ere._lent_et_douloureux.ogg`,
		original: "gymnopedie-1.ogg",
		download: `${UPLOADS}/9/90/Erik_Satie_-_gymnopedies_-_la_1_ere._lent_et_douloureux.ogg`,
		sha256: "419e37656856224227086df32d6d481a00a738961e08fca9f6147e472beea53e",
	},
	{
		id: "debussy-clair-de-lune",
		composer: "Claude Debussy",
		title: "Suite bergamasque: Clair de lune",
		performer: "Laurens Goedhart",
		...CC_BY_3,
		page: `${COMMONS}Clair_de_lune_(Claude_Debussy)_Suite_bergamasque.ogg`,
		original: "clair-de-lune.ogg",
		download: `${UPLOADS}/b/be/Clair_de_lune_%28Claude_Debussy%29_Suite_bergamasque.ogg`,
		sha256: "2f7a1e833f4e2408d9d1b893131863d790ba75cd5fbcf81292dc5ed6f25918fe",
	},
	{
		id: "schubert-impromptu-op90-3",
		pending: "reserve",
		composer: "Franz Schubert",
		title: "Impromptu in G-flat major, Op. 90 No. 3",
		performer: "Chiara Bertoglio",
		...CC_BY_3,
		page: "https://imslp.org/wiki/4_Impromptus,_D.899_(Schubert,_Franz)",
		original: "impromptu-op90-3.mp3",
		download: "https://ks15.imslp.org/files/imglnks/usimg/3/38/IMSLP262601-PMLP02062-03.mp3",
		sha256: "edf8afcf8dfa8ef55bf515b6cc87f7d5b70180b358ae4c899fb63d905780e722",
	},
	{
		id: "chopin-nocturne-op9-2",
		pending: "performer not confirmed",
		composer: "Frédéric Chopin",
		title: "Nocturne in E-flat major, Op. 9 No. 2",
		performer: "Frank Levy (file tag only)",
		publisher: "Musopen",
		...CC0,
		page: "https://archive.org/details/musopen-chopin",
		original: "nocturne-op9-2.m4a",
		download: "https://archive.org/download/musopen-chopin/NocturneOp9No2.m4a",
		sha256: "24f295a690384ac1c2362c9e071d3597367f36b57ca7c7816d0760e7ef87f7eb",
	},
	{
		id: "chopin-raindrop-prelude",
		pending: "performer not confirmed",
		composer: "Frédéric Chopin",
		title: "Prelude in D-flat major, Op. 28 No. 15 (Raindrop)",
		performer: "unknown",
		publisher: "Musopen",
		...CC0,
		page: "https://archive.org/details/musopen-chopin",
		original: "prelude-op28-15.mp3",
		download: "https://archive.org/download/musopen-chopin/Prelude%20Op.%2028%20no.%2015.mp3",
		sha256: "25500f881fd4c9e1de5bd82f1c79a9e8b7b8f8ae574296db2c407ba706b0731e",
	},
	{
		id: "beethoven-pathetique-2",
		pending: "evidence pending",
		composer: "Ludwig van Beethoven",
		title: "Pathétique Sonata, Op. 13: II. Adagio cantabile",
		performer: "Paul Pitman",
		publisher: "Musopen",
		...CC0,
		page: `${COMMONS}Beethoven,_Sonata_No._8_in_C_Minor_Pathetique,_Op._13_-_II._Adagio_cantabile.ogg`,
		original: "pathetique-2.ogg",
		download: `${UPLOADS}/6/63/Beethoven%2C_Sonata_No._8_in_C_Minor_Pathetique%2C_Op._13_-_II._Adagio_cantabile.ogg`,
		sha256: "96868eb250651f50522de6277528625172c8af78e238ff3b59dfc31004eb466a",
	},
];

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const amplitude = (db) => 10 ** (db / 20);

async function download(url) {
	const response = await fetch(url, { headers: { "User-Agent": "audio-prep/1.0" } });
	if (!response.ok) throw new Error(`${response.status} ${url}`);
	return Buffer.from(await response.arrayBuffer());
}

/** The archived original; only a missing one is fetched, and a wrong one is never kept. */
export async function originalFile(piece, dir = ORIGINALS, fetchData = download) {
	const file = path.join(dir, piece.original);
	const isArchived = fs.existsSync(file);
	const data = isArchived ? fs.readFileSync(file) : await fetchData(piece.download);
	const got = sha256(data);
	if (got !== piece.sha256) {
		throw new Error(
			`${piece.id}: ${isArchived ? file : piece.download} is not the pinned original (sha256 ${got})`,
		);
	}
	if (!isArchived) {
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(file, data);
	}
	return file;
}

const flat = (text) => text.replace(/\s+/g, " ");

/** Throws unless the licence was read for exactly this original and every quote is in its saved page. */
export function checkEvidence(piece, dir = EVIDENCE) {
	const file = path.join(dir, piece.id, "evidence.json");
	if (!fs.existsSync(file)) throw new Error(`${piece.id}: no evidence record ${file}`);
	const record = JSON.parse(fs.readFileSync(file, "utf8"));
	for (const key of ["sha256", "download", "performer", "licence", "licenceUrl"]) {
		if (record[key] !== piece[key]) throw new Error(`${piece.id}: evidence is for another ${key}`);
	}
	if (!/^\d{4}-\d{2}-\d{2}$/.test(record.readOn) || !record.statements?.length) {
		throw new Error(`${piece.id}: evidence without a date or a statement`);
	}
	for (const { page, statedBy, url, quote } of record.statements) {
		const saved = page && path.join(dir, piece.id, page);
		if (!statedBy || !url || !quote || !saved || !fs.existsSync(saved)) {
			throw new Error(`${piece.id}: incomplete evidence statement`);
		}
		if (!flat(fs.readFileSync(saved, "utf8")).includes(flat(quote))) {
			throw new Error(`${piece.id}: the quote is not in ${page}`);
		}
	}
}

/** Integrated loudness, loudness range and true peak (EBU R128). */
function measure(samples) {
	const { stderr } = run(
		"ffmpeg",
		["-hide_banner", "-nostats", ...RAW, "-i", "-", "-af", "ebur128=peak=true", "-f", "null", "-"],
		bytes(samples),
	);
	const summary = String(stderr).split("Summary:").at(-1);
	const value = (label) => Number(summary.match(new RegExp(`${label}:\\s+(-?[\\d.]+)`))?.[1]);
	return { lufs: value("I"), rangeLu: value("LRA"), truePeakDb: value("Peak") };
}

export function limitProblems({ lufs, rangeLu, truePeakDb }) {
	return [
		!(Math.abs(lufs - LIMITS.lufs) <= LIMITS.lufsTolerance) && `${lufs} LUFS`,
		!(truePeakDb <= LIMITS.truePeakDb) && `true peak ${truePeakDb} dBTP`,
		!(rangeLu <= LIMITS.rangeLu) && `loudness range ${rangeLu} LU`,
	].filter(Boolean);
}

/**
 * Cuts the silence off a levelled piece. The start keeps a lead-in before the first note; the end
 * keeps the decay until it stays under TRIM.endDb, or to the end of a recording whose room noise
 * is louder than that. The fades lie in the lead-in and in the last of the decay.
 */
export function trimSilence(samples) {
	const size = Math.round(WINDOW * RATE);
	const isLoud = (window, db) => {
		const part = samples.subarray(window * size, (window + 1) * size);
		return part.reduce((sum, v) => sum + v * v, 0) > part.length * amplitude(db) ** 2;
	};
	const windows = Math.ceil(samples.length / size);
	let first = 0;
	while (first < windows && !isLoud(first, TRIM.startDb)) first++;
	if (first === windows) throw new Error("nothing but silence");
	let last = windows - 1;
	while (!isLoud(last, TRIM.endDb)) last--;

	const note = first * size;
	const start = Math.max(0, note - Math.round(TRIM.leadIn * RATE));
	const end = Math.min(samples.length, (last + 1) * size);
	const out = samples.slice(start, end);
	const fadeIn = note - start;
	for (let i = 0; i < fadeIn; i++) out[i] *= i / fadeIn;
	const fadeOut = Math.min(Math.round(TRIM.fadeOut * RATE), out.length - fadeIn);
	for (let i = 0; i < fadeOut; i++) out[out.length - 1 - i] *= i / fadeOut;
	return out;
}

const level = (samples) => {
	const gain = amplitude(LIMITS.lufs - measure(samples).lufs);
	return samples.map((v) => v * gain);
};

function compress(samples) {
	const options = Object.entries(COMPRESSOR).map(([key, value]) => `${key}=${value}`);
	const { stdout } = run(
		"ffmpeg",
		["-v", "error", ...RAW, "-i", "-", "-af", `acompressor=${options.join(":")}`, ...RAW, "-"],
		bytes(samples),
	);
	return new Float32Array(
		stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length),
	);
}

/** Leaves room under the peak limit for what the MP3 encoder adds. */
const PEAK_CEILING = amplitude(LIMITS.truePeakDb - 0.7);

function master(source) {
	let samples = level(trimSilence(level(source)));
	const changes = ["mixed down to mono", "silence trimmed", "loudness levelled"];
	if (measure(samples).rangeLu > LIMITS.rangeLu) {
		samples = level(compress(samples));
		changes.push(`dynamic range gently compressed (${COMPRESSOR.ratio}:1)`);
	}
	if (samples.some((v) => Math.abs(v) > PEAK_CEILING)) {
		samples = limitLoop(samples, PEAK_CEILING, Math.round(0.005 * RATE));
		changes.push("highest peaks limited");
	}
	changes.push("encoded as MP3 in 30-second segments");
	return { samples, changes: changes.join(", ") };
}

const NUL = "\0";

/** ID3v2.4, UTF-8. Written by hand: ffmpeg cannot write the licence and source link frames. */
export function id3Tag({
	title,
	performer,
	publisher,
	composer,
	page,
	licence,
	licenceUrl,
	changes,
}) {
	const size = (n) => Buffer.from([21, 14, 7, 0].map((shift) => (n >> shift) & 0x7f));
	const frame = (id, body) => {
		const data = Buffer.from(body, "utf8");
		return Buffer.concat([Buffer.from(id), size(data.length), Buffer.alloc(2), data]);
	};
	const text = (id, value) => frame(id, `\x03${value}`);
	const frames = Buffer.concat([
		text("TIT2", title),
		text("TPE1", performer),
		text("TCOM", composer),
		...(publisher ? [text("TPUB", publisher)] : []),
		text("TXXX", `Licence${NUL}${licence}`),
		frame("WCOP", licenceUrl),
		frame("WOAS", page),
		frame("COMM", `\x03eng${NUL}Changes: ${changes}`),
	]);
	return Buffer.concat([Buffer.from("ID3\x04\0\0", "latin1"), size(frames.length), frames]);
}

/** The tag stands before the first segment, so every offset moves by its length. */
export function tagPiece(tag, { data, segments, ...rest }) {
	return {
		...rest,
		data: Buffer.concat([tag, data]),
		segments: segments.map(({ offset, bytes }) => ({ offset: offset + tag.length, bytes })),
	};
}

/** What the app plays of the served file: every segment without its margins. */
function playedSamples({ data, segments }, dir) {
	const margin = Math.round(MARGIN_SECONDS * RATE);
	const parts = segments.map(({ offset, bytes: length }) => {
		const file = path.join(dir, "segment.mp3");
		fs.writeFileSync(file, data.subarray(offset, offset + length));
		return decode(file).slice(margin, -margin);
	});
	fs.rmSync(path.join(dir, "segment.mp3"));
	const out = new Float32Array(parts.reduce((sum, { length }) => sum + length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

async function buildOne(piece, dir) {
	if (!piece.pending) checkEvidence(piece);
	const { samples, changes } = master(decode(await originalFile(piece)));
	const { data, seconds, segments } = tagPiece(id3Tag({ ...piece, changes }), buildPiece(samples));
	const measured = measure(playedSamples({ data, segments }, dir));
	const problems = limitProblems(measured);
	const hash = sha256(data);
	const preview = path.join(dir, "preview", `${piece.id}.mp3`);
	fs.writeFileSync(path.join(dir, `${hash}.mp3`), data);
	encodeMp3(samples, preview);
	console.log(
		`${piece.id.padEnd(26)} ${seconds.toFixed(1).padStart(5)} s  ${measured.lufs} LUFS  ` +
			`${measured.truePeakDb} dBTP  ${measured.rangeLu} LU  ${hash.slice(0, 12)}  ` +
			`${[piece.pending, ...problems].filter(Boolean).join(", ") || "ok"}  (${changes})`,
	);
	const { id, composer, title, performer, publisher, licence, licenceUrl, page } = piece;
	return {
		problems,
		entry: {
			...{ id, composer, title, performer, publisher, licence, licenceUrl, page, changes },
			original: { download: piece.download, sha256: piece.sha256 },
			...{ hash, bytes: data.length, seconds: Number(seconds.toFixed(3)), ...measured, segments },
		},
	};
}

async function build() {
	fs.rmSync(OUT, { recursive: true, force: true });
	fs.mkdirSync(path.join(OUT, "preview"), { recursive: true });
	const pieces = [];
	const tooFar = [];
	for (const piece of PIECES) {
		const { entry, problems } = await buildOne(piece, OUT);
		if (piece.pending) continue;
		if (problems.length) tooFar.push(`${piece.id}: ${problems.join(", ")}`);
		pieces.push(entry);
	}
	if (tooFar.length) throw new Error(`outside the limits, drop it: ${tooFar.join("; ")}`);
	const ffmpeg = String(run("ffmpeg", ["-version"]).stdout).split(" ")[2];
	const manifest = { draft: DRAFT, ffmpeg, limits: LIMITS, pieces };
	fs.writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, "\t")}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await build();
