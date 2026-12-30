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
import { cn } from "@lesefluss/ui/utils";
import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { BookMarked, BookOpenText, Globe, Languages, Loader2, Search } from "lucide-react";
import type React from "react";
import { NOTICE_ACTION_CLASS } from "../../components/notice-bar";
import { Section } from "../../components/section-header";
import { useLookupSources } from "../../services/db/hooks/use-dictionaries";
import { settingsHooks } from "../../services/db/hooks/use-settings";
import { type LookupSource, sourcesForBook } from "../../services/dictionaries/order";
import { lookupWord } from "../../services/dictionary/client";
import { dictionaryKeys } from "../../services/dictionary/query-keys";
import { useIsOnline } from "../../services/social/cache";
import { wikipediaEdition, wikipediaSearchUrl } from "../../services/wikipedia/client";
import { openLink } from "../../utils/open-link";
import { hyphenationLang } from "./hyphenation-lang";
import {
	isOfflineMiss,
	OfflineDictionarySection,
	useOfflineLookup,
} from "./lookup-offline-sections";
import {
	lookupErrorText,
	MAX_LOOKUP_WORDS,
	noEntryText,
	webSearchUrl,
	wordCount,
} from "./lookup-text";
import { useWikipediaSummary, WikipediaSection } from "./lookup-wikipedia-section";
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
	const isOnline = useIsOnline();
	const navigate = useNavigate();
	// Loaded while the drawer is closed, so a lookup opens with every section in place.
	// Until the order is read no section shows, so a turned-off source is never asked.
	const lookupSources = useLookupSources();
	const { data: settings } = settingsHooks.useSettings();
	const sources = sourcesForBook(lookupSources ?? [], lang);
	const isWikipediaOn = settings?.wikipediaEnabled ?? true;
	const showsWikipedia = lookupSources !== undefined && isWikipediaOn;
	const wordAction = !isPassage && word;

	return (
		<Drawer
			open={isOpen}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			{/* A lookup's height is fixed from the start: answers arriving fill it, or scroll inside it, and never move the bottom-anchored drawer or its buttons. */}
			<DrawerContent
				className={isPassage ? undefined : "h-[min(32rem,70vh)] md:h-[min(26rem,60vh)]"}
				data-testid="lookup-drawer"
			>
				<DrawerHeader className="flex flex-row items-center justify-between gap-2">
					<DrawerTitle className="min-w-0 flex-1 truncate">{word ?? ""}</DrawerTitle>
					<DrawerDescription className="sr-only">
						The meaning of the selected text
					</DrawerDescription>
					<div className="flex items-center gap-1">
						{onSearch && wordAction && (
							<Button
								variant="ghost"
								size="icon"
								onClick={() => onSearch(wordAction)}
								aria-label="Search in book"
								title="Search in book"
							>
								<Search />
							</Button>
						)}
						{onAddToGlossary && wordAction && (
							<Button
								variant="ghost"
								size="icon"
								onClick={() => onAddToGlossary(wordAction)}
								aria-label="Add to glossary"
								title="Add to glossary"
							>
								<BookMarked />
							</Button>
						)}
					</div>
				</DrawerHeader>

				<div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4">
					{/* Nothing leaves the device for these until their tap. Translate may open an app that works offline. */}
					<div className="flex flex-wrap gap-2">
						<Button variant="outline" size="sm" onClick={() => word && void openTranslation(word)}>
							<Languages />
							Translate
						</Button>
						<Button
							variant="outline"
							size="sm"
							disabled={!isOnline}
							onClick={() => word && openLink(webSearchUrl(word))}
							aria-label="Search the web"
						>
							<Globe />
							Web
						</Button>
						{!isPassage && isWikipediaOn && (
							<Button
								variant="outline"
								size="sm"
								disabled={!isOnline}
								onClick={() => word && openLink(wikipediaSearchUrl(edition, word))}
								aria-label="Search Wikipedia"
							>
								<BookOpenText />
								Wikipedia
							</Button>
						)}
					</div>
					{!isOnline && (
						<p className="m-0 pt-2 text-muted-foreground text-xs" data-testid="lookup-offline-note">
							Offline. Searching the web needs a connection.
						</p>
					)}

					{word &&
						(isPassage ? (
							<p className="m-0 pt-6 text-muted-foreground text-sm">
								Look up takes a word, a name or a phrase of up to {MAX_LOOKUP_WORDS} words.
								Translate or search a longer passage.
							</p>
						) : (
							<LookupResults
								word={word}
								lang={lang}
								sources={sources}
								edition={edition}
								showsWikipedia={showsWikipedia}
							/>
						))}
				</div>

				{/* Outside the scrolling answers, so a long lookup never pushes it below the fold. */}
				<div className="shrink-0 border-border border-t px-4 pt-2 pb-4" data-testid="lookup-footer">
					<button
						type="button"
						className={cn(NOTICE_ACTION_CLASS, "text-sm")}
						onClick={() => {
							onClose();
							void navigate({ to: "/tabs/settings/dictionaries" });
						}}
					>
						Manage dictionaries
					</button>
				</div>
			</DrawerContent>
		</Drawer>
	);
};

/**
 * One section per source in the order `sources` gives, Wikipedia last. Sources
 * that answered with no entry fold into one line under them, so a phrase or a
 * book in another language does not stack empty sections.
 */
function LookupResults({
	word,
	lang,
	sources,
	edition,
	showsWikipedia,
}: {
	word: string;
	lang?: string | null;
	sources: readonly LookupSource[];
	edition: string;
	showsWikipedia: boolean;
}) {
	const imported = sources.flatMap((s) => (s.kind === "imported" ? [s.dictionary] : []));
	const offline = useOfflineLookup(word, lang, imported);
	const online = useWiktionary(
		word,
		lang,
		sources.some((s) => s.kind === "wiktionary"),
	);
	const wikipedia = useWikipediaSummary(word, edition, showsWikipedia);
	const onlineEntry = answersPhrase(word, online.data) ? (online.data?.entry ?? null) : null;

	const missed: string[] = [];
	const sections = sources.map((source) => {
		if (source.kind === "wiktionary") {
			if (online.isSuccess && !onlineEntry) {
				missed.push(WIKTIONARY);
				return null;
			}
			return <WiktionarySection key={source.id} query={online} entry={onlineEntry} />;
		}
		const result = offline.data?.find((r) => r.dictionaryId === source.id);
		if (isOfflineMiss(offline.isPending, result)) {
			missed.push(source.dictionary.name);
			return null;
		}
		return (
			<OfflineDictionarySection
				key={source.id}
				word={word}
				dictionary={source.dictionary}
				isPending={offline.isPending}
				result={result}
			/>
		);
	});
	const isWikipediaMiss = wikipedia.data?.kind === "none";
	if (showsWikipedia && isWikipediaMiss) missed.push("Wikipedia");

	return (
		<>
			{sections}
			{showsWikipedia && !isWikipediaMiss && (
				<WikipediaSection edition={edition} query={wikipedia} />
			)}
			{missed.length > 0 && (
				<p className="m-0 pt-6 text-muted-foreground text-sm" data-testid="lookup-no-entry">
					{noEntryText(word, missed)}
				</p>
			)}
		</>
	);
}

const WIKTIONARY = "Wiktionary";

function useWiktionary(word: string, lang: string | null | undefined, enabled: boolean) {
	return useQuery({
		queryKey: dictionaryKeys.lookup(word, lang ?? null),
		queryFn: ({ signal }) => lookupWord({ word, lang, signal }),
		staleTime: Number.POSITIVE_INFINITY,
		enabled,
		// Offline, the default mode would pause the query on a spinner instead of saying so.
		networkMode: "always",
	});
}

function WiktionarySection({
	query: { data, isPending, isError },
	entry,
}: {
	query: UseQueryResult<DictionaryLookupResponse>;
	entry: DictionaryEntry | null;
}) {
	return (
		<Section
			title={WIKTIONARY}
			aside={<FallbackLang data={data} />}
			data-testid="lookup-dictionary"
		>
			{isPending && (
				// A short definition's height, so most answers move the drawer little.
				<div className="flex h-[4lh] items-center justify-center text-sm">
					<Loader2 className="size-5 animate-spin text-muted-foreground" />
				</div>
			)}

			{isError && (
				<p className="m-0 text-muted-foreground text-sm">{lookupErrorText(WIKTIONARY)}</p>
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
