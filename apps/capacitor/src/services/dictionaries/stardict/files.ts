import { refuse } from "./errors";

export type FileRole = "ifo" | "idx" | "idxGz" | "syn" | "dict" | "dictDz";
export type ArchiveKind = "zip" | "tar" | "tarGz";

const ROLE_SUFFIXES: Array<[string, FileRole]> = [
	[".idx.gz", "idxGz"],
	[".dict.dz", "dictDz"],
	[".dict.gz", "dictDz"],
	[".ifo", "ifo"],
	[".idx", "idx"],
	[".syn", "syn"],
	[".dict", "dict"],
];

const ARCHIVE_SUFFIXES: Array<[string, ArchiveKind]> = [
	[".tar.gz", "tarGz"],
	[".tgz", "tarGz"],
	[".tar", "tar"],
	[".zip", "zip"],
];

/** Archives this app has no reader for; their files have to be picked unpacked. */
const UNREADABLE_ARCHIVES = [
	".tar.bz2",
	".tbz2",
	".tbz",
	".bz2",
	".tar.xz",
	".txz",
	".xz",
	".7z",
	".rar",
];

const baseName = (name: string) => name.slice(name.lastIndexOf("/") + 1).toLowerCase();

/** macOS resource forks ride along in archives made in Finder; they are never the dictionary. */
const isJunk = (name: string) => name.includes("__MACOSX/") || baseName(name).startsWith("._");

export function roleOf(name: string): FileRole | null {
	if (isJunk(name)) return null;
	const base = baseName(name);
	return ROLE_SUFFIXES.find(([suffix]) => base.endsWith(suffix))?.[1] ?? null;
}

export function archiveKindOf(name: string): ArchiveKind | null {
	const base = baseName(name);
	return ARCHIVE_SUFFIXES.find(([suffix]) => base.endsWith(suffix))?.[1] ?? null;
}

export function isUnreadableArchive(name: string): boolean {
	const base = baseName(name);
	return UNREADABLE_ARCHIVES.some((suffix) => base.endsWith(suffix));
}

const stemOf = (name: string) => {
	const base = baseName(name);
	const suffix = ROLE_SUFFIXES.find(([s]) => base.endsWith(s))?.[0] ?? "";
	return base.slice(0, base.length - suffix.length);
};

export type Bundle<T> = { ifo: T; idx: T; syn: T | null; dict: T };

/**
 * The one dictionary among `files`: its `.ifo`, and the `.idx`, `.dict` and
 * `.syn` that share its name. A part named differently is still taken when it
 * is the only one of its kind.
 */
export function pickBundle<T extends { name: string }>(files: readonly T[]): Bundle<T> {
	const withRole = files.flatMap((file) => {
		const role = roleOf(file.name);
		return role ? [{ file, role }] : [];
	});
	if (withRole.length === 0) refuse("NOT_STARDICT");
	const ifos = withRole.filter((f) => f.role === "ifo");
	if (ifos.length > 1) refuse("MORE_THAN_ONE");
	const ifo = ifos[0];
	if (!ifo) return refuse("MISSING_FILES");
	const stem = stemOf(ifo.file.name);

	const choose = (roles: FileRole[]): T | null => {
		const candidates = withRole.filter((f) => roles.includes(f.role));
		const named = candidates.filter((f) => stemOf(f.file.name) === stem);
		const pool = named.length > 0 ? named : candidates;
		if (pool.length > 1) refuse("MORE_THAN_ONE");
		return pool[0]?.file ?? null;
	};
	const idx = choose(["idx", "idxGz"]);
	const dict = choose(["dict", "dictDz"]);
	if (!idx || !dict) return refuse("MISSING_FILES");
	return { ifo: ifo.file, idx, dict, syn: choose(["syn"]) };
}
