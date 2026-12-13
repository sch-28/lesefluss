import type { Marked } from "@/services/search/marked";

/** Text with its search hits marked. */
export function MarkedText({ value }: { value: Marked }) {
	if (value.matches.length === 0) return <>{value.text}</>;
	const parts: React.ReactNode[] = [];
	let at = 0;
	for (const [start, end] of value.matches) {
		if (start > at) parts.push(value.text.slice(at, start));
		parts.push(
			<mark key={start} className="rounded-sm bg-mark text-foreground">
				{value.text.slice(start, end)}
			</mark>,
		);
		at = end;
	}
	if (at < value.text.length) parts.push(value.text.slice(at));
	return <>{parts}</>;
}
