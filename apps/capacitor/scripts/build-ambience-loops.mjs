// Rebuilds the ambient sound loops (LESE-431.1): `node scripts/build-ambience-loops.mjs`
// downloads the pinned sources and writes public/ambience/ and sounds.json;
// `--check` measures the committed loops instead. Needs ffmpeg with libmp3lame.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = path.join(APP, "public");
const MANIFEST = path.join(APP, "src/services/ambience/sounds.json");

const AMBIE_COMMIT = "a133c879417be75d24aecee1e249195cb54033c0";
const AMBIE = `https://raw.githubusercontent.com/jenius-apps/ambie/${AMBIE_COMMIT}/src/AmbientSounds.Uwp/Assets/Sounds`;
const BLANKET_COMMIT = "88127f234de8471d5593dc482e2f2fddf1981045";
const BLANKET = `https://raw.githubusercontent.com/rafaelmardojai/blanket/${BLANKET_COMMIT}/data/resources/sounds`;
const CC0 = "CC0 1.0";

// `start`, `length` and `fade` are seconds: the loop is `length` long and reads
// `length + fade` of the source, clear of fade-ins, dips and the train's stop.
const SOUNDS = [
	{
		id: "rain",
		group: "nature",
		download: `${AMBIE}/rain.wav`,
		sha256: "5a68ea94b6e1d83e77db80fbc55d7c2f7abef192879dfb6a9b859c1c3f753fa0",
		start: 35.1,
		length: 23,
		fade: 2,
		title: "Rain heavy 1 (rural)",
		author: "jmbphilmes",
		page: "https://freesound.org/s/200270/",
		licence: CC0,
	},
	{
		id: "thunder",
		group: "nature",
		download: `${AMBIE}/thunder.mp3`,
		sha256: "376bf069316be852eff2b8473d08375ae87cb1138fb38d0ccf07b35398d57a66",
		start: 8.5,
		length: 48,
		fade: 2.5,
		title: "thunder",
		author: "hifijohn",
		page: "https://freesound.org/s/242735/",
		licence: CC0,
	},
	{
		id: "wind",
		group: "nature",
		download: `${AMBIE}/wind.wav`,
		sha256: "eb05f8ffd7cac63bb926cdf8909d295786e21fbaca919d8ba448cda3a4059ff0",
		start: 0.05,
		length: 14.9,
		fade: 2,
		title: "wind-noise.wav",
		author: "jorge0000",
		page: "https://freesound.org/s/361053/",
		licence: CC0,
	},
	{
		id: "waves",
		group: "nature",
		download: `${AMBIE}/beach.wav`,
		sha256: "7ca6e70f2ab234a767e55b4a197abd10dedfe2a3c63806f5243c6cd3c58d2084",
		start: 1,
		length: 30,
		fade: 2,
		title: "Sea Barcelona Beach Traffic Voices.wav",
		author: "jordir",
		page: "https://freesound.org/s/360578/",
		licence: CC0,
	},
	{
		id: "stream",
		group: "nature",
		download: `${AMBIE}/creek.wav`,
		sha256: "3926d7cf09975740dc39baec395a4117ea06a8f4a322978a44798b3245863777",
		start: 0.05,
		length: 23,
		fade: 2,
		title: "Burbling Brook",
		author: "hargissssound",
		page: "https://freesound.org/s/324591/",
		licence: CC0,
	},
	{
		id: "birds",
		group: "nature",
		download: `${AMBIE}/birds.wav`,
		sha256: "1b0a19cab4c14ca7263e3ddcc91cf10a7b3de157b94175af4215ff48025b0fda",
		start: 0.05,
		length: 11.6,
		fade: 1.5,
		title: "Spring Birds Raw (New Jersey)",
		author: "hargissssound",
		page: "https://freesound.org/s/345851/",
		licence: CC0,
	},
	{
		id: "crickets",
		group: "nature",
		download: `${BLANKET}/summer-night.ogg`,
		sha256: "2eb2efb8f5c6733e74dc8546f2ecfac40407e8242a9eed96a72e0fc68790ac6f",
		start: 23.5,
		length: 23.5,
		fade: 2,
		title: "Crickets Chirping At Night",
		author: "Lisa Redfern",
		page: "https://soundbible.com/2083-Crickets-Chirping-At-Night.html",
		licence: "public domain",
	},
	{
		id: "rainforest",
		group: "nature",
		download: `${AMBIE}/Rainforest.mp3`,
		sha256: "83f98bf8ed6009cae72ee3494ccf785284a65b339c6fb591ebf03792ec86ffcb",
		start: 17.5,
		length: 32,
		fade: 2.5,
		title: "Rain Sound and Rainforest.mp3",
		author: "INNORECORDS",
		page: "https://freesound.org/s/457447/",
		licence: CC0,
	},
	{
		id: "underwater",
		group: "nature",
		download: `${AMBIE}/underwater.wav`,
		sha256: "25a76a92409646c7052de484e7366d11f0e3d28f50fbe40ad301dbbcf03bc38c",
		start: 0.05,
		length: 21.4,
		fade: 2,
		title: "Underwater Ambience",
		author: "Kinoton",
		page: "https://freesound.org/s/393819/",
		licence: CC0,
	},
	{
		id: "fire",
		group: "nature",
		download: `${AMBIE}/fireplace.wav`,
		sha256: "e3c10a5a1c328edbf261a87f66ce150234cabfb88a169ec3f0de70fabc561b20",
		start: 0.05,
		length: 15.5,
		fade: 2,
		title: "13_Fire in fireplace.wav",
		author: "16FThumaF",
		page: "https://freesound.org/s/499032/",
		licence: CC0,
	},
	{
		id: "cafe",
		group: "places",
		download: `${AMBIE}/coffeeshop.mp3`,
		sha256: "efd0d9abe9bd210d922e9c1b0246508d44a45b5adbad6cc110397b10b9424e03",
		start: 62,
		length: 30,
		fade: 2,
		title: "370973__waweee__coffee-shop-ambience_remastered.mp3",
		author: "C_Rogers",
		page: "https://freesound.org/s/453074/",
		licence: CC0,
	},
	{
		id: "train",
		group: "places",
		download: "https://bigsoundbank.com/UPLOAD/flac/2727.flac",
		sha256: "c5802414f499ac9a3271c0e7f56fb14a3bb204f7bc431b6c020787494f5b0540",
		start: 2,
		length: 30,
		fade: 2,
		title: "Train car",
		author: "Joseph Sardin",
		page: "https://bigsoundbank.com/train-car-s2727.html",
		licence: CC0,
	},
];

export const RATE = 44100;
const KBPS = 96;
/** The loop goes on for this long before and after itself in the file: decoders differ in how much encoder delay they cut. */
const MARGIN = 0.25;
const LUFS_TARGET = -26;
const LUFS_TOLERANCE = 1;
const PEAK_LIMIT = 10 ** (-3 / 20);
const MAX_SECONDS = 60;
/** The step over the seam may not exceed this share of the steps inside the loop. */
const JUMP_PERCENTILE = 0.999;
const SEAM_WINDOW = 1;
const MAX_SEAM_RMS_DB = 3;
/** MP3 encoder and decoder delay a browser may leave in (LAME's 576 + 529 samples). */
const DECODER_SHIFTS = [0, 1105, -1105];

export function run(command, args, input) {
	const result = spawnSync(command, args, { input, maxBuffer: 1 << 30 });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`${command}: ${result.stderr}`);
	return result;
}

const floats = (buffer) =>
	new Float32Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.length));
export const bytes = (samples) =>
	Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
export const RAW = ["-f", "f32le", "-ar", String(RATE), "-ac", "1"];

export const decode = (file) =>
	floats(run("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a:0", ...RAW, "-"]).stdout);

function loudness(samples) {
	const { stderr } = run(
		"ffmpeg",
		["-hide_banner", "-nostats", ...RAW, "-i", "-", "-af", "ebur128", "-f", "null", "-"],
		bytes(samples),
	);
	return Number(String(stderr).match(/Summary:[\s\S]*?I:\s+(-?[\d.]+) LUFS/)?.[1]);
}

/** The end of the excerpt fades out over its start, so the last sample leads into the first. */
export function circularCrossfade(source, length, fade) {
	const loop = source.slice(0, length);
	for (let i = 0; i < fade; i++) {
		const angle = ((i + 0.5) / fade) * (Math.PI / 2);
		loop[i] = source[i] * Math.sin(angle) + source[length + i] * Math.cos(angle);
	}
	return loop;
}

/** Look-ahead peak limiter over a loop: it wraps around, so it adds no seam. */
export function limitLoop(loop, ceiling, reach) {
	const n = loop.length;
	const at = (i) => ((i % n) + n) % n;
	const held = new Float32Array(n).fill(1);
	for (let i = 0; i < n; i++) {
		const peak = Math.abs(loop[i]);
		if (peak <= ceiling) continue;
		for (let j = i - reach; j <= i + reach; j++)
			held[at(j)] = Math.min(held[at(j)], ceiling / peak);
	}
	const out = new Float32Array(n);
	let sum = 0;
	for (let j = -reach; j <= reach; j++) sum += held[at(j)];
	for (let i = 0; i < n; i++) {
		out[i] = loop[i] * Math.min(1, sum / (2 * reach + 1));
		sum += held[at(i + reach + 1)] - held[at(i - reach)];
	}
	return out;
}

/** Limiting takes loudness away again, so the gain is set in a few rounds. */
function normalise(loop) {
	let gain = 10 ** ((LUFS_TARGET - loudness(loop)) / 20);
	let out = loop;
	for (let round = 0; round < 6; round++) {
		out = limitLoop(
			loop.map((v) => v * gain),
			PEAK_LIMIT,
			Math.round(0.005 * RATE),
		);
		const off = LUFS_TARGET - loudness(out);
		if (Math.abs(off) <= 0.1) break;
		gain *= 10 ** (off / 20);
	}
	return out;
}

const rms = (samples) => Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);

/** What a player hears that jumps from `end` back to `start`. */
export function measureSeam(samples, start, end) {
	const loop = samples.subarray(start, end);
	const steps = new Float32Array(loop.length - 1);
	for (let i = 1; i < loop.length; i++) steps[i - 1] = Math.abs(loop[i] - loop[i - 1]);
	steps.sort();
	const window = Math.round(SEAM_WINDOW * RATE);
	return {
		jump: Math.abs(loop[0] - loop[loop.length - 1]),
		maxJump: steps[Math.floor((steps.length - 1) * JUMP_PERCENTILE)],
		rmsDb: Math.abs(20 * Math.log10(rms(loop.subarray(0, window)) / rms(loop.subarray(-window)))),
	};
}

function check(file, { id, loopStart, loopEnd }) {
	const channels = run("ffprobe", [
		...["-v", "error", "-show_entries", "stream=channels", "-of", "csv=p=0", file],
	]);
	const samples = decode(file);
	const start = Math.round(loopStart * RATE);
	const end = Math.round(loopEnd * RATE);
	const seams = DECODER_SHIFTS.map((shift) => measureSeam(samples, start + shift, end + shift));
	const lufs = loudness(samples.subarray(start, end));
	const jump = Math.max(...seams.map((s) => s.jump));
	const { maxJump } = seams[0];
	const rmsDb = Math.max(...seams.map((s) => s.rmsDb));
	const seconds = loopEnd - loopStart;
	const problems = [
		String(channels.stdout).trim() !== "1" && "not mono",
		seconds > MAX_SECONDS && `longer than ${MAX_SECONDS} s`,
		end + 1105 > samples.length && "the loop runs past the file",
		!(Math.abs(lufs - LUFS_TARGET) <= LUFS_TOLERANCE) && `${lufs} LUFS`,
		!(jump <= maxJump) && "a jump at the seam",
		!(rmsDb <= MAX_SEAM_RMS_DB) && "a level change at the seam",
	].filter(Boolean);
	console.log(
		`${id.padEnd(11)} ${seconds.toFixed(1).padStart(4)} s  ${lufs.toFixed(1)} LUFS  ` +
			`seam step ${jump.toFixed(4)} (max ${maxJump.toFixed(4)})  seam RMS ${rmsDb.toFixed(1)} dB  ` +
			`${Math.round(fs.statSync(file).size / 1000)} KB  ${problems.join(", ") || "ok"}`,
	);
	return problems.length === 0;
}

async function fetchSource({ id, download, sha256 }, dir) {
	const response = await fetch(download, { headers: { "User-Agent": "audio-prep/1.0" } });
	if (!response.ok) throw new Error(`${id}: ${response.status} ${download}`);
	const data = Buffer.from(await response.arrayBuffer());
	const got = createHash("sha256").update(data).digest("hex");
	if (got !== sha256) throw new Error(`${id}: ${download} changed (sha256 ${got})`);
	const file = path.join(dir, id);
	fs.writeFileSync(file, data);
	return file;
}

/** One complete mono MP3. A file, not a pipe: only then ffmpeg can write how much delay to cut. */
export function encodeMp3(samples, file) {
	run(
		"ffmpeg",
		["-v", "error", "-y", ...RAW, "-i", "-", "-c:a", "libmp3lame", "-b:a", `${KBPS}k`].concat([
			...[
				"-map_metadata",
				"-1",
				"-fflags",
				"+bitexact",
				"-flags:a",
				"+bitexact",
				"-f",
				"mp3",
				file,
			],
		]),
		bytes(samples),
	);
}

function encode(loop, file) {
	const margin = Math.round(MARGIN * RATE);
	const padded = new Float32Array(loop.length + 2 * margin);
	padded.set(loop.subarray(-margin));
	padded.set(loop, margin);
	padded.set(loop.subarray(0, margin), margin + loop.length);
	encodeMp3(padded, file);
}

/** Names the directory after the files in it: a re-encoded sound always gets a new URL. */
export function ambienceVersion(files) {
	const hash = createHash("sha256");
	for (const file of [...files].sort())
		hash.update(path.basename(file)).update(fs.readFileSync(file));
	return hash.digest("hex").slice(0, 12);
}

async function build() {
	const work = fs.mkdtempSync(path.join(os.tmpdir(), "ambience-"));
	try {
		const out = path.join(work, "out");
		fs.mkdirSync(out);
		const built = [];
		for (const sound of SOUNDS) {
			const source = decode(await fetchSource(sound, work));
			const [start, length, fade] = [sound.start, sound.length, sound.fade].map((s) =>
				Math.round(s * RATE),
			);
			if (start + length + fade > source.length) throw new Error(`${sound.id}: excerpt too long`);
			const excerpt = source.subarray(start, start + length + fade);
			const file = path.join(out, `${sound.id}.mp3`);
			encode(normalise(circularCrossfade(excerpt, length, fade)), file);
			const { id, group, title, author, page, licence, download, sha256 } = sound;
			built.push({
				...{ id, group, file: `${id}.mp3`, loopStart: MARGIN },
				loopEnd: Number((MARGIN + sound.length).toFixed(2)),
				source: { title, author, page, licence, download, sha256 },
			});
		}
		const version = ambienceVersion(built.map(({ file }) => path.join(out, file)));
		const manifest = { dir: `ambience/${version}/`, sounds: built };
		fs.rmSync(path.join(PUBLIC, "ambience"), { recursive: true, force: true });
		fs.cpSync(out, path.join(PUBLIC, manifest.dir), { recursive: true });
		fs.mkdirSync(path.dirname(MANIFEST), { recursive: true });
		fs.writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, "\t")}\n`);
	} finally {
		fs.rmSync(work, { recursive: true, force: true });
	}
}

function checkAll() {
	const { dir, sounds } = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
	const results = sounds.map((sound) => check(path.join(PUBLIC, dir, sound.file), sound));
	if (results.includes(false)) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	if (!process.argv.includes("--check")) await build();
	checkAll();
}
