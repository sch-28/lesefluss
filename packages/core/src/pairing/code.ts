import { DEVICE_LINK_CODE_ALPHABET } from "../device-link";

export const PAIR_ORIGIN = "https://lesefluss.app";
export const PAIR_PATH = "/pair";
export const PAIR_SID_LENGTH = 8;
/** 16 characters of a 32-letter alphabet: 80 bits, in the link and the typed code alike. */
export const PAIR_SECRET_LENGTH = 16;

export type PairCode = { sid: string; secret: string };

function isCodeText(text: string, length: number): boolean {
	if (text.length !== length) return false;
	for (const char of text) if (!DEVICE_LINK_CODE_ALPHABET.includes(char)) return false;
	return true;
}

export const isPairSid = (sid: string) => isCodeText(sid, PAIR_SID_LENGTH);
export const isPairSecret = (secret: string) => isCodeText(secret, PAIR_SECRET_LENGTH);

/** Uniform over the alphabet: 256 is a multiple of 32, so a byte's low five bits pick a letter. */
export function randomCodeText(length: number): string {
	const bytes = crypto.getRandomValues(new Uint8Array(length));
	let text = "";
	for (const byte of bytes) text += DEVICE_LINK_CODE_ALPHABET[byte & 31];
	return text;
}

export const newPairSecret = () => randomCodeText(PAIR_SECRET_LENGTH);

/** What the QR code holds. The secret sits in the fragment, which no server or log receives. */
export function pairLink({ sid, secret }: PairCode, origin: string = PAIR_ORIGIN): string {
	return `${origin}${PAIR_PATH}#${sid}.${secret}`;
}

/** "ABCD-EFGH-JKLM-NPQR-STUV-WXYZ": the session, then the secret, in groups of four. */
export function formatPairCode({ sid, secret }: PairCode): string {
	return (`${sid}${secret}`.match(/.{1,4}/g) ?? []).join("-");
}

function fromCompact(compact: string): PairCode | null {
	const sid = compact.slice(0, PAIR_SID_LENGTH);
	const secret = compact.slice(PAIR_SID_LENGTH);
	return isPairSid(sid) && isPairSecret(secret) ? { sid, secret } : null;
}

/** The part after `#` of a pair link: `<sid>.<secret>`. */
export function parsePairFragment(fragment: string): PairCode | null {
	const [sid = "", secret = "", ...rest] = fragment.replace(/^#/, "").split(".");
	if (rest.length) return null;
	return isPairSid(sid) && isPairSecret(secret) ? { sid, secret } : null;
}

/** A pair link on exactly one of `origins` and this path. */
export function parsePairLink(
	raw: string,
	origins: readonly string[] = [PAIR_ORIGIN],
): PairCode | null {
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		return null;
	}
	if (!origins.includes(url.origin) || url.pathname !== PAIR_PATH || url.search) return null;
	return parsePairFragment(url.hash);
}

/** What the user typed or pasted: the code in any case and spacing, or the full link. */
export function parsePairInput(
	raw: string,
	origins: readonly string[] = [PAIR_ORIGIN],
): PairCode | null {
	const text = raw.trim();
	if (/^https?:\/\//i.test(text)) return parsePairLink(text, origins);
	return fromCompact(text.toUpperCase().replace(/[^A-Z0-9]/g, ""));
}
