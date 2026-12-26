/** The lookup drawer. Each source is its own section that loads and fails on its own, so one being down never hides another. */

import type { DictionaryEntry, DictionaryLookupResponse, DictionarySense } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import {
	Drawer,
	DrawerContent,
	DrawerDescription,
	DrawerHeader,
	DrawerTitle,
} from "@lesefluss/ui/drawer";
import { onlineManager, useQuery } from "@tanstack/react-query";
import { Bookmark, BookOpenText, Globe, Languages, Loader2, Search } from "lucide-react";
import type React from "react";
import { Section } from "../../components/section-header";
import { useLookupSources } from "../../services/db/hooks/use-dictionaries";
import { type LookupSource, sourcesForBook } from "../../services/dictionaries/order";
import { lookupWord } from "../../services/dictionary/client";
import { dictionaryKeys } from "../../services/dictionary/query-keys";
import { wikipediaEdition, wikipediaSearchUrl } from "../../services/wikipedia/client";
import { openLink } from "../../utils/open-link";
import { hyphenationLang } from "./hyphenation-lang";
import { OfflineDictionarySection, useOfflineLookup } from "./lookup-offline-sections";
import { MAX_LOOKUP_WORDS, webSearchUrl, wordCount } from "./lookup-text";
import { WikipediaSection } from "./lookup-wikipedia-section";
import { openTranslation } from "./open-translation";

export interface DictionaryModalProps {
	/** Original casing, as the text appears in the book; a phrase keeps its spaces. */
	word: string | null;
	/** The book's language, unvalidated; the server normalises it. */
	lang?: string | null;
	onClose: () => void;
	onSearch?: (word: string) => void;
	onAddToGlossary?: (word: string) => void;
}

const MAX_DEFINITIONS = 3;

/**
 * One heading per part of speech, in first-seen order.
 *
 * Not consecutive-only: the server orders by rank then by entry, so a word with
 * two noun entries either side of a verb would otherwise render "NOUN" twice.
 */
function groupByPartOfSpeech(
	senses: DictionarySense[],
): { pos: string; senses: DictionarySense[] }[] {
	const groups = new Map<string, DictionarySense[]>();
	for (const sense of senses) {
		const existing = groups.get(sense.partOfSpeech);
		if (existing) existing.push(sense);
		else groups.set(sense.partOfSpeech, [sense]);
	}
	return [...groups].map(([pos, list]) => ({ pos, senses: list }));
}

const DictionaryModal: React.FC<DictionaryModalProps> = ({
	word,
	lang,
	onClose,
	onSearch,
	onAddToGlossary,
}) => {
	const isOpen = word !== null;
	const isPassage = wordCount(word ?? "") > MAX_LOOKUP_WORDS;
	const edition = wikipediaEdition(hyphenationLang(lang));
	// Loaded while the drawer is closed, so a lookup opens with every section in place.
	// Until the order is read no section shows, so a turned-off Wiktionary is never asked.
	const sources = sourcesForBook(useLookupSources() ?? [], lang);

	return (
		<Drawer
			open={isOpen}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			{/* A lookup's height is fixed from the start: answers arriving fill it, or scroll inside it, and never move the bottom-anchored drawer or its buttons. */}
			<DrawerContent
				className={isPassage ? undefined : "h-[min(36rem,85vh)]"}
				data-testid="lookup-drawer"
			>
				<DrawerHeader className="flex flex-row items-center justify-between gap-2">
					<DrawerTitle className="min-w-0 flex-1 truncate">{word ?? ""}</DrawerTitle>
					<DrawerDescription className="sr-only">
						The meaning of the selected text
					</DrawerDescription>
					<div className="flex items-center gap-1">
						{onSearch && word && (
							<Button
								variant="ghost"
								size="icon"
								onClick={() => onSearch(word)}
								aria-label="Search in book"
								title="Search in book"
							>
								<Search />
							</Button>
						)}
						{onAddToGlossary && word && (
							<Button
								variant="ghost"
								size="icon"
								onClick={() => onAddToGlossary(word)}
								aria-label="Add to glossary"
								title="Add to glossary"
							>
								<Bookmark />
							</Button>
						)}
					</div>
				</DrawerHeader>

				<div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 pb-6">
					{/* Nothing leaves the device for these until their tap. */}
					<div className="flex flex-wrap gap-2">
						<Button variant="outline" size="sm" onClick={() => word && void openTranslation(word)}>
							<Languages />
							Translate
						</Button>
						<Button
							variant="outline"
							size="sm"
							onClick={() => word && openLink(webSearchUrl(word))}
						>
							<Globe />
							Search the web
						</Button>
						<Button
							variant="outline"
							size="sm"
							onClick={() => word && openLink(wikipediaSearchUrl(edition, word))}
						>
							<BookOpenText />
							Search Wikipedia
						</Button>
					</div>

					{word &&
						(isPassage ? (
							<p className="m-0 pt-6 text-muted-foreground text-sm">
								Look up takes a word, a name or a phrase of up to {MAX_LOOKUP_WORDS} words.
								Translate or search a longer passage.
							</p>
						) : (
							<>
								<DictionarySections word={word} lang={lang} sources={sources} />
								<WikipediaSection text={word} edition={edition} />
							</>
						))}
				</div>
			</DrawerContent>
		</Drawer>
	);
};

/** One section per enabled dictionary, in the order `sources` gives. */
function DictionarySections({
	word,
	lang,
	sources,
}: {
	word: string;
	lang?: string | null;
	sources: readonly LookupSource[];
}) {
	const imported = sources.flatMap((s) => (s.kind === "imported" ? [s.dictionary] : []));
	const offline = useOfflineLookup(word, lang, imported);
	return sources.map((source) =>
		source.kind === "wiktionary" ? (
			<DictionarySection
				key={source.id}
				word={word}
				lang={lang}
				title={imported.length > 0 ? "Wiktionary" : "Dictionary"}
			/>
		) : (
			<OfflineDictionarySection
				key={source.id}
				word={word}
				dictionary={source.dictionary}
				isPending={offline.isPending}
				result={offline.data?.find((r) => r.dictionaryId === source.id)}
			/>
		),
	);
}

function DictionarySection({
	word,
	lang,
	title,
}: {
	word: string;
	lang?: string | null;
	title: string;
}) {
	const { data, isPending, isError } = useQuery({
		queryKey: dictionaryKeys.lookup(word, lang ?? null),
		queryFn: ({ signal }) => lookupWord({ word, lang, signal }),
		staleTime: Number.POSITIVE_INFINITY,
		// Offline, the default mode would pause the query on a spinner instead of saying so.
		networkMode: "always",
	});
	const entry: DictionaryEntry | null = answersPhrase(word, data) ? (data?.entry ?? null) : null;

	return (
		<Section title={title} aside={<FallbackLang data={data} />} data-testid="lookup-dictionary">
			{isPending && (
				// A short definition's height, so most answers move the drawer little.
				<div className="flex h-[4lh] items-center justify-center text-sm">
					<Loader2 className="size-5 animate-spin text-muted-foreground" />
				</div>
			)}

			{isError && (
				<p className="m-0 text-muted-foreground text-sm">
					{isOffline()
						? "Offline. This dictionary needs a connection."
						: "Could not load definition. Check your connection."}
				</p>
			)}

			{!isPending && !isError && !entry && (
				<p className="m-0 text-muted-foreground text-sm">
					No definition found for &ldquo;{word}&rdquo;.
				</p>
			)}

			{entry && (
				<div className="flex flex-col gap-4">
					{data?.lemma && (
						<p className="m-0 text-muted-foreground text-sm">
							{data.lemma.from} &rarr; <span className="text-foreground">{entry.word}</span>
							{data.lemma.note && <span className="block text-xs">{data.lemma.note}</span>}
						</p>
					)}

					{groupByPartOfSpeech(entry.senses ?? []).map((group, groupIndex) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: entries share a part of speech and glosses repeat, so no content key is unique; the list is immutable per query result
						<div key={`${groupIndex}-${group.pos}`} className="flex flex-col gap-2">
							{/* ui-rules-allow: uppercase-tracked -- the reader stays as it is (LESE-215) */}
							<p className="m-0 font-semibold text-foreground text-xs uppercase tracking-wide">
								{group.pos}
							</p>
							<ol className="m-0 flex flex-col gap-2 pl-5 text-sm">
								{group.senses.slice(0, MAX_DEFINITIONS).map((sense, senseIndex) => (
									// biome-ignore lint/suspicious/noArrayIndexKey: see above
									<li key={`${groupIndex}-${senseIndex}`}>
										<span className="text-foreground">{sense.gloss}</span>
										{sense.example && (
											<span className="text-muted-foreground italic">
												{" "}
												&ldquo;{sense.example}&rdquo;
											</span>
										)}
									</li>
								))}
							</ol>
						</div>
					))}

					{/* Required by CC BY-SA, which the dictionary data is licensed under. */}
					{data?.attribution?.url && (
						<button
							type="button"
							className="m-0 cursor-pointer border-0 bg-transparent p-0 text-left text-2xs text-muted-foreground"
							onClick={() => openLink(data.attribution.url)}
						>
							{data.attribution.source} &middot; {data.attribution.license}
						</button>
					)}
				</div>
			)}
		</Section>
	);
}

const isOffline = () =>
	!onlineManager.isOnline() || (typeof navigator !== "undefined" && navigator.onLine === false);

/**
 * The catalog's key drops spaces, so "a part" finds "apart". An entry for another
 * word than a phrase asked for is no answer to it; an inflected phrase still is.
 */
function answersPhrase(text: string, data: DictionaryLookupResponse | undefined): boolean {
	const entry = data?.entry;
	if (!entry || !/\s/.test(text) || data.lemma) return true;
	const spaced = (s: string) => s.toLowerCase().replace(/['’]/g, "").replace(/\s+/g, " ").trim();
	return spaced(entry.word) === spaced(text);
}

/**
 * Says which dictionary answered when it isn't the book's own language: a silent
 * English answer inside a German book would look authoritative.
 */
function FallbackLang({ data }: { data: DictionaryLookupResponse | undefined }) {
	const entry = data?.entry;
	if (!entry || !data?.requested || entry.lang === data.requested) return null;
	return (
		<span className="rounded bg-muted px-1.5 py-0.5 font-medium text-2xs text-foreground uppercase">
			<span aria-hidden="true">{entry.lang}</span>
			<span className="sr-only">Definition from the {entry.lang} dictionary</span>
		</span>
	);
}

export default DictionaryModal;
