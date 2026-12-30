/** Formats a definition can come in; anything else (sounds, pictures, resources) is skipped. */
export type EntryPart =
	| { kind: "text"; text: string }
	| { kind: "markup"; format: "html" | "pango" | "xml"; text: string };

const decoder = new TextDecoder("utf-8");

const PLAIN_TYPES = new Set(["m", "l", "t", "y", "w"]);
const MARKUP_TYPES: Record<string, "html" | "pango" | "xml"> = {
	h: "html",
	g: "pango",
	x: "xml",
	k: "xml",
};

function partOf(type: string, data: Uint8Array): EntryPart | null {
	if (PLAIN_TYPES.has(type)) return { kind: "text", text: decoder.decode(data) };
	const format = MARKUP_TYPES[type];
	return format ? { kind: "markup", format, text: decoder.decode(data) } : null;
}

const isLower = (type: string) => type >= "a" && type <= "z";

/**
 * Splits one definition into its parts. With `sametypesequence` the types are
 * given once and the last part runs to the end; without, each part starts with
 * its type byte. A lowercase type is text ending in NUL, an uppercase one binary
 * data after a 4-byte big-endian size. A part that runs past the end is cut there.
 */
export function parseEntry(bytes: Uint8Array, sameTypeSequence: string | null): EntryPart[] {
	const parts: EntryPart[] = [];
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let pos = 0;

	const take = (type: string, last: boolean) => {
		let data: Uint8Array;
		if (last) {
			data = bytes.subarray(pos);
			pos = bytes.byteLength;
		} else if (isLower(type)) {
			const end = bytes.indexOf(0, pos);
			const stop = end < 0 ? bytes.byteLength : end;
			data = bytes.subarray(pos, stop);
			pos = stop + 1;
		} else {
			if (pos + 4 > bytes.byteLength) {
				pos = bytes.byteLength;
				return;
			}
			const size = view.getUint32(pos);
			const start = pos + 4;
			const stop = Math.min(bytes.byteLength, start + size);
			data = bytes.subarray(start, stop);
			pos = stop;
		}
		const part = partOf(type, data);
		if (part) parts.push(part);
	};

	if (sameTypeSequence) {
		const types = [...sameTypeSequence];
		types.forEach((type, i) => {
			if (pos < bytes.byteLength || i === types.length - 1) take(type, i === types.length - 1);
		});
	} else {
		while (pos < bytes.byteLength) {
			const type = String.fromCharCode(bytes[pos] as number);
			pos++;
			take(type, false);
		}
	}
	return parts.filter((part) => part.text.trim() !== "");
}
