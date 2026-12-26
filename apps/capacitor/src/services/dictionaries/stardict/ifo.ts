import { DICTIONARY_LIMITS, refuse } from "./errors";

const MAGIC = "StarDict's dict ifo file";

export type Ifo = {
	version: "2.4.2" | "3.0.0";
	bookName: string;
	wordCount: number;
	synWordCount: number | null;
	idxFileSize: number;
	idxOffsetBits: 32 | 64;
	sameTypeSequence: string | null;
	lang: string | null;
	author: string | null;
	description: string | null;
	website: string | null;
	date: string | null;
};

const decoder = new TextDecoder("utf-8", { fatal: true });

function count(value: string | undefined): number | null {
	if (value === undefined || !/^\d{1,12}$/.test(value.trim())) return null;
	return Number(value.trim());
}

/** A language code the lookup can match a book's language against, or null. */
function languageOf(fields: Map<string, string>): string | null {
	const raw = fields.get("lang") ?? fields.get("sourcelang") ?? null;
	const code = raw?.trim().toLowerCase().split(/[-_ ]/)[0];
	return code && /^[a-z]{2,3}$/.test(code) ? code : null;
}

export function parseIfo(bytes: Uint8Array): Ifo {
	if (bytes.byteLength > DICTIONARY_LIMITS.ifoBytes) refuse("DESCRIPTION_DAMAGED");
	let text: string;
	try {
		text = decoder.decode(bytes);
	} catch {
		return refuse("DESCRIPTION_DAMAGED");
	}
	const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
	if (lines[0]?.trim() !== MAGIC) refuse("NOT_STARDICT");
	const fields = new Map<string, string>();
	for (const line of lines.slice(1)) {
		const eq = line.indexOf("=");
		if (eq > 0) fields.set(line.slice(0, eq).trim().toLowerCase(), line.slice(eq + 1));
	}

	const version = fields.get("version")?.trim();
	if (version !== "2.4.2" && version !== "3.0.0") return refuse("DESCRIPTION_DAMAGED");
	const bookName = fields.get("bookname")?.trim();
	const wordCount = count(fields.get("wordcount"));
	const idxFileSize = count(fields.get("idxfilesize"));
	if (!bookName || wordCount === null || idxFileSize === null) refuse("DESCRIPTION_DAMAGED");
	if (wordCount > DICTIONARY_LIMITS.words) refuse("TOO_MANY_WORDS");
	if (idxFileSize > DICTIONARY_LIMITS.idxBytes) refuse("TOO_LARGE");

	const bitsField = fields.get("idxoffsetbits")?.trim();
	const idxOffsetBits = bitsField === undefined || bitsField === "32" ? 32 : 64;
	if (bitsField !== undefined && bitsField !== "32" && bitsField !== "64")
		refuse("DESCRIPTION_DAMAGED");
	if (idxOffsetBits === 64 && version !== "3.0.0") refuse("DESCRIPTION_DAMAGED");

	const synField = fields.get("synwordcount");
	const synWordCount = synField === undefined ? null : count(synField);
	if (synField !== undefined && synWordCount === null) refuse("DESCRIPTION_DAMAGED");
	if (synWordCount !== null && synWordCount > DICTIONARY_LIMITS.synonyms) refuse("TOO_MANY_WORDS");

	const optional = (key: string) => fields.get(key)?.trim() || null;
	return {
		version,
		bookName: bookName.slice(0, 200),
		wordCount,
		synWordCount,
		idxFileSize,
		idxOffsetBits,
		sameTypeSequence: optional("sametypesequence"),
		lang: languageOf(fields),
		author: optional("author"),
		description: optional("description"),
		website: optional("website"),
		date: optional("date"),
	};
}
