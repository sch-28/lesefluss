import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import type React from "react";
import { createElement, useMemo, useState } from "react";
import { NOTICE_ACTION_CLASS } from "../../components/notice-bar";
import { Section } from "../../components/section-header";
import { importedDictionaryKeys } from "../../services/db/hooks/query-keys";
import type { DictionaryRow } from "../../services/db/schema";
import {
	lookupOffline,
	type OfflineEntry,
	type OfflineLookup,
} from "../../services/dictionaries/lookup";
import { type EntryNode, type EntryTag, sanitizeMarkup } from "../../services/dictionaries/markup";
import type { EntryPart } from "../../services/dictionaries/stardict/entry";
import { dictionaryStore } from "../../services/dictionaries/store";

/** Characters of one entry shown before "Show more". */
export const ENTRY_PREVIEW_CHARS = 20_000;

const NOTE_CLASS = "m-0 text-muted-foreground text-sm";

/** One query for every imported dictionary the drawer shows, answered from the device alone. */
export function useOfflineLookup(
	word: string,
	lang: string | null | undefined,
	dictionaries: readonly DictionaryRow[],
) {
	return useQuery({
		queryKey: [...importedDictionaryKeys.lookup(word, lang ?? null), dictionaries.map((d) => d.id)],
		queryFn: async () => {
			const store = dictionaryStore();
			return store ? lookupOffline(word, dictionaries, store, lang) : [];
		},
		enabled: dictionaries.length > 0,
		// Nothing here needs the network; the default mode would pause offline.
		networkMode: "always",
	});
}

/** Answered with nothing: the drawer folds it into one line with the other misses. */
export const isOfflineMiss = (isPending: boolean, result: OfflineLookup | undefined) =>
	!isPending && !!result && !result.failed && result.entries.length === 0;

export function OfflineDictionarySection({
	word,
	dictionary,
	isPending,
	result,
}: {
	word: string;
	dictionary: DictionaryRow;
	isPending: boolean;
	result: OfflineLookup | undefined;
}) {
	return (
		<Section title={dictionary.name} data-testid="lookup-offline-dictionary">
			{isPending ? (
				// The online dictionary's loading height, so both sections load alike.
				<div className="flex h-[4lh] items-center justify-center text-sm">
					<Loader2 className="size-5 animate-spin text-muted-foreground" />
				</div>
			) : !result || result.failed ? (
				<p className={NOTE_CLASS}>This dictionary could not be read.</p>
			) : (
				<div className="flex flex-col gap-4">
					{result.entries.map((entry, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: a dictionary may list one headword twice; the list is fixed per lookup
						<OfflineEntryView key={i} word={word} entry={entry} />
					))}
				</div>
			)}
		</Section>
	);
}

function OfflineEntryView({ word, entry }: { word: string; entry: OfflineEntry }) {
	const [expanded, setExpanded] = useState(false);
	const maxChars = expanded ? Number.POSITIVE_INFINITY : ENTRY_PREVIEW_CHARS;
	const rendered = useMemo(() => renderParts(entry.parts, maxChars), [entry.parts, maxChars]);

	return (
		<div className="flex flex-col gap-2 text-foreground text-sm">
			{entry.stemmed && (
				<p className={NOTE_CLASS}>
					{word} &rarr; <span className="text-foreground">{entry.headword}</span>
				</p>
			)}
			{rendered.content}
			{rendered.truncated && (
				<button
					type="button"
					className={`${NOTICE_ACTION_CLASS} self-start text-sm`}
					onClick={() => setExpanded(true)}
				>
					Show more
				</button>
			)}
		</div>
	);
}

function renderParts(
	parts: readonly EntryPart[],
	maxChars: number,
): { content: React.ReactNode[]; truncated: boolean } {
	let left = maxChars;
	let truncated = false;
	const content: React.ReactNode[] = [];
	for (const [i, part] of parts.entries()) {
		if (left <= 0) {
			truncated = true;
			break;
		}
		if (part.kind === "text") {
			const text = part.text.length > left ? part.text.slice(0, left) : part.text;
			truncated ||= text.length < part.text.length;
			left -= text.length;
			content.push(
				<p key={i} className="m-0 whitespace-pre-line break-words">
					{text}
				</p>,
			);
			continue;
		}
		const sanitized = sanitizeMarkup(part.text, left);
		truncated ||= sanitized.truncated;
		left -= textLength(sanitized.nodes);
		content.push(
			<div
				key={i}
				// HTML says its breaks with tags; Pango and XDXF with the newlines in their text.
				className={part.format === "html" ? "break-words" : "whitespace-pre-line break-words"}
			>
				{renderNodes(sanitized.nodes)}
			</div>,
		);
	}
	return { content, truncated };
}

const textLength = (nodes: readonly EntryNode[]): number =>
	nodes.reduce<number>(
		(n, node) => n + (typeof node === "string" ? node.length : textLength(node.children)),
		0,
	);

const TAG_CLASS: Partial<Record<EntryTag, string>> = {
	p: "m-0",
	ul: "m-0 list-disc pl-5",
	ol: "m-0 list-decimal pl-5",
};

/** Index keys: sanitized markup has no identity, and it is rebuilt whole per render. */
function renderNodes(nodes: readonly EntryNode[]): React.ReactNode[] {
	return nodes.map((node, key) => {
		if (typeof node === "string") return node;
		if (node.tag === "br") return createElement("br", { key });
		// Children as one keyed array, not spread: an entry may have more than a call takes arguments.
		return createElement(
			node.tag,
			{ key, className: TAG_CLASS[node.tag] },
			renderNodes(node.children),
		);
	});
}
