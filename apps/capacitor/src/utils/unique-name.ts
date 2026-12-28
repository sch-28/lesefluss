/** `name`, or "name (2)" and so on where it is taken, cut to stay within `maxLength`. */
export function uniqueName(name: string, taken: readonly string[], maxLength: number): string {
	const names = new Set(taken.map((n) => n.toLowerCase()));
	if (!names.has(name.toLowerCase())) return name;
	for (let n = 2; ; n++) {
		const suffix = ` (${n})`;
		const candidate = `${name.slice(0, maxLength - suffix.length).trimEnd()}${suffix}`;
		if (!names.has(candidate.toLowerCase())) return candidate;
	}
}
