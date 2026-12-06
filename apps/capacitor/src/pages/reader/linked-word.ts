const LEADING = /^[([{<'"]+/;
const TRAILING = /[.,;:!?)\]}>'"]+$/;

/** A linked word cut into the brackets and punctuation around it and the part to underline. */
export function linkedWordParts(word: string): [lead: string, linked: string, trail: string] {
	const lead = LEADING.exec(word)?.[0] ?? "";
	const rest = word.slice(lead.length);
	const trail = TRAILING.exec(rest)?.[0] ?? "";
	if (trail.length === rest.length) return ["", word, ""];
	return [lead, rest.slice(0, rest.length - trail.length), trail];
}
