import type { BookWords } from "./scene-entries";

const MIN_MENTIONS = 3;
/** A name is almost never written small: "Will" is a name only where "will" is rare. */
const MAX_LOWER_SHARE = 0.1;
/** Above this share of capitalised words inside sentences the language capitalises its nouns, as German does. */
const NOUN_CAPITALS_SHARE = 0.12;
/** And its capitalised words often follow an article; a page full of names has the first sign, not this one. */
const NOUNS_AFTER_ARTICLE_SHARE = 0.15;
const MAX_ARTICLE_SHARE = 0.1;
/** A word that stands in one longer name this often is suggested as that name. */
const IN_FULL_NAME_SHARE = 0.6;
const MAX_NAME_WORDS = 3;

const words = (list: string) => new Set(list.trim().split(/\s+/));

/** Before a name, and never one themselves. */
const TITLES = words(`
	mr mrs ms miss dr prof professor sir lord lady madam madame captain colonel major sergeant general
	king queen prince princess duke duchess baron count countess father sister brother uncle aunt master saint st
	herr frau fräulein doktor graf gräfin könig königin prinz prinzessin kapitän onkel tante
	monsieur mme mlle m señor señora señorita don doña
`);

const SPEECH_VERBS = words(`
	said says asked asks replied replies answered whispered muttered shouted cried called nodded smiled laughed
	sighed murmured growled snapped shrugged grinned frowned
	sagte sagt fragte fragt antwortete rief flüsterte murmelte nickte lächelte lachte seufzte meinte erwiderte
	dit demanda répondit murmura cria dijo preguntó respondió murmuró gritó
`);

const ARTICLES = words(`
	the a an der die das den dem des ein eine einen einem einer eines im am zum zur vom beim ins
	le la les un une des du el los las una unos unas al del
`);

const NOT_NAMES = words(`
	i i'm i've i'll i'd god gods gott dieu dios majesty highness honor honour lordship ladyship
	chapter kapitel chapitre capítulo journal diary part book prologue epilogue
	monday tuesday wednesday thursday friday saturday sunday
	january february march april may june july august september october november december
	montag dienstag mittwoch donnerstag freitag samstag sonntag
	januar februar märz mai juni juli oktober dezember
	english french german spanish italian russian american british irish scottish chinese japanese latin greek
	european christian christmas easter bible internet earth
	sie ihr ihnen ihre ihrem ihren du dich dir euch
	yes no oh ah well okay ok hey
`);

/** Ends a sentence, or opens speech: the next word is capitalised in any case. */
const SENTENCE_BREAK = /[.!?…:"“”„«»‹›‘*]|\n\n/u;
const PARAGRAPH = "\n\n";
const TOKEN = /\p{L}[\p{L}\p{M}\p{N}]*(?:['’-]\p{L}[\p{L}\p{M}\p{N}]*)*/gu;

type Count = {
	inSentence: number;
	atStart: number;
	lower: number;
	afterArticle: number;
	/** Next to a title or a speech verb: a person. */
	person: number;
	inRuns: Map<string, number>;
};

export type NameSuggestion = {
	label: string;
	/** The longer name it also appears in. */
	fullName: string | null;
	mentions: number;
};

const bare = (token: string) => token.replace(/['’]s$/i, "");
const isAllCaps = (word: string) => word.length > 1 && word === word.toUpperCase();

/**
 * Counts the capitalised words of the text read so far. It only ever reads up to
 * the word it is given, so a name still ahead is never suggested.
 */
export class NameTally {
	private counts = new Map<string, Count>();
	private at = 0;
	private sentenceWords = 0;
	private sentenceCapitals = 0;
	private capitalsAfterArticle = 0;
	private previous: string | null = null;
	private gap = PARAGRAPH;
	private run: string[] = [];

	constructor(private readonly book: BookWords) {}

	/** Reads on towards `word`, at most `maxChars` at once; false while text is left. */
	readTo(word: number, maxChars = Number.POSITIVE_INFINITY): boolean {
		const end = this.book.charOf(word);
		if (end < this.at) this.reset();
		const { text } = this.book;
		const stop = this.at + maxChars;
		while (this.at < end && this.at < stop) {
			const next = text.indexOf(PARAGRAPH, this.at);
			const paragraphEnd = next < 0 ? text.length : next + 2;
			const isStart = this.at === 0 || text.startsWith(PARAGRAPH, this.at - 2);
			if (isStart && isHeading(text.slice(this.at, paragraphEnd).trim())) {
				this.endRun();
				this.at = Math.min(paragraphEnd, end);
				this.gap = PARAGRAPH;
				continue;
			}
			const to = Math.min(paragraphEnd, end);
			this.read(text.slice(this.at, to));
			this.at = to;
		}
		return this.at >= end;
	}

	private reset() {
		this.counts.clear();
		this.at = 0;
		this.sentenceWords = 0;
		this.sentenceCapitals = 0;
		this.capitalsAfterArticle = 0;
		this.previous = null;
		this.gap = PARAGRAPH;
		this.run = [];
	}

	private countOf(word: string): Count {
		let count = this.counts.get(word);
		if (!count) {
			count = {
				inSentence: 0,
				atStart: 0,
				lower: 0,
				afterArticle: 0,
				person: 0,
				inRuns: new Map(),
			};
			this.counts.set(word, count);
		}
		return count;
	}

	private read(chunk: string) {
		let from = 0;
		for (const match of chunk.matchAll(TOKEN)) {
			const gap = this.gap + chunk.slice(from, match.index);
			this.gap = "";
			from = match.index + match[0].length;
			this.token(match[0], gap);
		}
		this.gap += chunk.slice(from);
	}

	private token(token: string, gap: string) {
		const word = bare(token);
		const lower = word.toLowerCase();
		const before = this.previous?.toLowerCase() ?? "";
		// "Mr. Darcy", "J. Smith": that dot ends no sentence.
		const isAbbreviation = TITLES.has(before) || before.length === 1;
		const isStart =
			this.previous === null || SENTENCE_BREAK.test(isAbbreviation ? gap.replace(".", "") : gap);
		const isCapital = /^\p{Lu}/u.test(word);
		if (!isStart) {
			this.sentenceWords++;
			if (isCapital) this.sentenceCapitals++;
			if (isCapital && ARTICLES.has(before)) this.capitalsAfterArticle++;
		}
		const isName =
			isCapital &&
			lower.length > 1 &&
			!isAllCaps(word) &&
			!NOT_NAMES.has(lower.replace("’", "'")) &&
			!TITLES.has(lower) &&
			!ARTICLES.has(lower);

		if (this.run.length > 0 && (!isName || !/^\s$/.test(gap))) this.endRun();
		if (isName) {
			const count = this.countOf(word);
			if (isStart) count.atStart++;
			else count.inSentence++;
			if (!isStart && ARTICLES.has(before)) count.afterArticle++;
			if (TITLES.has(before) || SPEECH_VERBS.has(before)) count.person++;
			// "But Victra": the word a sentence starts with is no part of the name after it.
			if (!isStart) this.run.push(word);
		} else if (!isCapital) {
			this.countOf(lower).lower++;
			const speaker = this.previous && this.counts.get(bare(this.previous));
			if (speaker && SPEECH_VERBS.has(lower) && /^\s$/.test(gap)) speaker.person++;
		}
		// A possessive ends the name: "Darrow's Mustang" is two.
		if (isName && word !== token) this.endRun();
		this.previous = token;
	}

	private endRun() {
		if (this.run.length > 1 && this.run.length <= MAX_NAME_WORDS) {
			const name = this.run.join(" ");
			for (const word of new Set(this.run)) {
				const { inRuns } = this.countOf(word);
				inRuns.set(name, (inRuns.get(name) ?? 0) + 1);
			}
		}
		this.run = [];
	}

	/** The names read so far, people first, then by mentions. */
	names(): NameSuggestion[] {
		const hasNounCapitals =
			this.sentenceCapitals > this.sentenceWords * NOUN_CAPITALS_SHARE &&
			this.capitalsAfterArticle > this.sentenceCapitals * NOUNS_AFTER_ARTICLE_SHARE;
		const merged = hasNounCapitals ? withoutGenitives(this.counts) : this.counts;
		const found = new Map<string, NameSuggestion & { person: number }>();
		for (const [word, count] of merged) {
			const mentions = count.inSentence + count.atStart;
			if (count.inSentence < MIN_MENTIONS) continue;
			const lower = merged.get(word.toLowerCase())?.lower ?? 0;
			if (lower > (mentions + lower) * MAX_LOWER_SHARE) continue;
			if (
				hasNounCapitals &&
				(count.person === 0 || count.afterArticle > count.inSentence * MAX_ARTICLE_SHARE)
			)
				continue;
			const [fullName, together] = [...count.inRuns].reduce<[string | null, number]>(
				(most, run) => (run[1] > most[1] ? run : most),
				[null, 0],
			);
			const isAlwaysFull = fullName !== null && together > mentions * IN_FULL_NAME_SHARE;
			const label = isAlwaysFull ? fullName : word;
			const known = found.get(label);
			if (known && known.mentions >= mentions) continue;
			found.set(label, {
				label,
				fullName: !isAlwaysFull && together >= 2 ? fullName : null,
				mentions,
				person: count.person,
			});
		}
		return [...found.values()]
			.filter(({ label }) => !isMoreThanOneOf(label, found))
			.sort((a, b) => Number(b.person > 0) - Number(a.person > 0) || b.mentions - a.mentions)
			.map(({ person: _, ...name }) => name);
	}
}

/** "Harry Potter" while Harry is a name of his own: one person, listed once. */
const isMoreThanOneOf = (label: string, found: ReadonlyMap<string, unknown>) =>
	label.includes(" ") && label.split(" ").some((word) => found.has(word));

/** The label changes as the book goes on ("Harry Potter", later "Harry"), so a dismissal holds for both. */
function isDismissed({ label, fullName }: NameSuggestion, dismissed: readonly string[]) {
	const own = label.toLowerCase().split(" ");
	return dismissed.some((name) => {
		const words = name.split(" ");
		return (
			name === fullName?.toLowerCase() ||
			own.every((word) => words.includes(word)) ||
			words.every((word) => own.includes(word))
		);
	});
}

/** "Annas" counts as Anna where both are read. */
function withoutGenitives(counts: ReadonlyMap<string, Count>): Map<string, Count> {
	const merged = new Map(counts);
	for (const [word, count] of counts) {
		const base = word.endsWith("s") ? merged.get(word.slice(0, -1)) : undefined;
		if (!base || base.inSentence <= count.inSentence) continue;
		merged.delete(word);
		merged.set(word.slice(0, -1), {
			...base,
			inSentence: base.inSentence + count.inSentence,
			atStart: base.atStart + count.atStart,
		});
	}
	return merged;
}

/** The importer writes a chapter's title as a "#" line; a plain text has short lines without an end. */
function isHeading(paragraph: string): boolean {
	return (
		paragraph.startsWith("#") ||
		(paragraph.length < 60 && !/[.!?…,;:"“”»«—-]/u.test(paragraph) && !paragraph.includes("\n"))
	);
}

const MAX_SUGGESTIONS = 5;

/** What to offer: names with no entry yet and not dismissed, those in the scene first. */
export function suggestionsFrom(
	names: readonly NameSuggestion[],
	{
		scene,
		labels,
		dismissed,
	}: { scene: string; labels: readonly string[]; dismissed: readonly string[] },
): NameSuggestion[] {
	const known = new Set(labels.flatMap((label) => label.toLowerCase().split(/\s+/)));
	const isOpen = (name: NameSuggestion) =>
		!isDismissed(name, dismissed) &&
		!name.label
			.toLowerCase()
			.split(" ")
			.some((word) => known.has(word));
	const inScene = (name: NameSuggestion) => scene.includes(name.label);
	return names
		.filter(isOpen)
		.sort((a, b) => Number(inScene(b)) - Number(inScene(a)))
		.slice(0, MAX_SUGGESTIONS);
}
