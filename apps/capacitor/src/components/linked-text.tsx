import type React from "react";
import { urlBreakParts } from "@/pages/reader/linked-word";
import { openLink } from "@/utils/open-link";

const URL_IN_TEXT = /https?:\/\/[^\s<>"]+/gi;
const TRAILING_PUNCT = /[.,;:!?)\]}>'"\u2019\u201d\u3001\u3002\uff09\uff0c]+$/;

/** Drops the sentence's punctuation after an address, but keeps a ")" the address opened itself. */
function trimUrl(raw: string): string {
	let url = raw.replace(TRAILING_PUNCT, "");
	const rest = raw.slice(url.length);
	for (const char of rest) {
		const opens = url.split("(").length - 1;
		const closes = url.split(")").length - 1;
		if (char !== ")" || opens <= closes) break;
		url += char;
	}
	return url;
}

/** A long address wraps after its separators, not mid-word. */
function breakableUrl(url: string): React.ReactNode[] {
	return urlBreakParts(url).flatMap((piece, i) =>
		// biome-ignore lint/suspicious/noArrayIndexKey: pieces of one fixed address
		i === 0 ? [piece] : [<wbr key={i} />, piece],
	);
}

/** Plain text with every http(s) address in it a link that opens outside the app. */
export function LinkedText({ text }: { text: string }) {
	const parts: React.ReactNode[] = [];
	let last = 0;
	for (const match of text.matchAll(URL_IN_TEXT)) {
		const url = trimUrl(match[0]);
		if (url.length <= "https://".length) continue;
		parts.push(text.slice(last, match.index));
		parts.push(
			<a
				key={match.index}
				href={url}
				target="_blank"
				rel="noopener noreferrer"
				onClick={(e) => {
					e.preventDefault();
					openLink(url);
				}}
				className="text-primary underline underline-offset-4"
			>
				{breakableUrl(url)}
			</a>,
		);
		last = match.index + url.length;
	}
	parts.push(text.slice(last));
	return <>{parts}</>;
}
