import { Button } from "@lesefluss/ui/button";
import { cn } from "@lesefluss/ui/utils";
import { Check, Plus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { toast } from "@/components/toast";
import type { GlossaryEntry } from "@/services/db/schema";
import { GlossaryHeading, GlossaryRow } from "./annotations-panel";
import { dismissName, restoreName, useDismissedNames } from "./dismissed-names";
import { type NameSuggestion, type NameTally, suggestionsFrom } from "./name-suggestions";
import type { ReaderApi } from "./reader-api/types";
import { type BookWords, entriesInScene, sceneText } from "./scene-entries";

export type SceneInput = {
	words: BookWords;
	tally: NameTally;
	api: Pick<ReaderApi, "visibleWords" | "onUserNavigate">;
	/** Where reading stands, also while the view looks elsewhere in the book. */
	readWord: () => number;
	chapterStartOf: (word: number) => number;
	onAddName: (label: string) => void;
};

/** About a frame's work on a phone: a long book is counted over many. */
const CHARS_PER_STEP = 30_000;
const RECOUNT_MS = 400;

/** The lists as they stood when a name was added, until the pointer or focus leaves: nothing moves under a second click. */
type Held = { hasEntries: boolean; inScene: GlossaryEntry[]; suggested: NameSuggestion[] };

type Scene = { text: string; readTo: number };

/** Who of the glossary is in the scene on screen, and names read so far that have no entry yet. */
export function GlossaryScene({
	bookId,
	entries,
	onOpen,
	...input
}: SceneInput & {
	bookId: string;
	entries: GlossaryEntry[];
	onOpen: (entry: GlossaryEntry) => void;
}) {
	const { words, api, readWord, chapterStartOf } = input;
	const sectionRef = useRef<HTMLDivElement>(null);
	const [scene, setScene] = useState<Scene | null>(null);
	const look = useRef<() => void>(() => {});
	look.current = () => {
		const visible = api.visibleWords();
		if (!visible) return;
		const text = sceneText(words, visible, chapterStartOf(visible.first));
		const readTo = readWord();
		setScene((was) => (was?.text === text && was.readTo === readTo ? was : { text, readTo }));
	};
	useEffect(() => {
		look.current();
		return api.onUserNavigate(() => {
			// A list someone points at or tabs through holds still.
			const section = sectionRef.current;
			if (section?.matches(":hover") || section?.querySelector(":focus-visible")) return;
			look.current();
		});
	}, [api]);

	const inScene = useMemo(() => entriesInScene(scene?.text ?? "", entries), [scene, entries]);
	const names = useNames(input.tally, scene?.readTo ?? null);
	const dismissed = useDismissedNames(bookId);
	const suggested = useMemo(
		() =>
			suggestionsFrom(names, {
				scene: scene?.text ?? "",
				labels: entries.map((entry) => entry.label),
				dismissed,
			}),
		[names, scene, entries, dismissed],
	);

	const [held, setHeld] = useState<Held | null>(null);
	const [added, setAdded] = useState<readonly string[]>([]);
	const now: Held = { hasEntries: entries.length > 0, inScene, suggested };
	const shown = held ?? now;
	const add = (label: string) => {
		setHeld((was) => was ?? now);
		setAdded((was) => [...was, label]);
		input.onAddName(label);
	};
	const release = () => {
		if (!held) return;
		setHeld(null);
		setAdded([]);
		look.current();
	};

	return (
		<div
			ref={sectionRef}
			tabIndex={-1}
			className="outline-none"
			// A finger lifts before its tap counts, so after a touch the lists hold until focus leaves.
			onPointerLeave={release}
			onBlur={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget) && !e.currentTarget.matches(":hover"))
					release();
			}}
		>
			<span role="status" className="sr-only">
				{added.length > 0 && `${added.at(-1)} added`}
			</span>
			{shown.hasEntries && (
				<section aria-label="In this scene" data-testid="glossary-scene">
					<GlossaryHeading>In this scene</GlossaryHeading>
					{shown.inScene.length > 0 ? (
						shown.inScene.map((entry) => (
							<GlossaryRow key={entry.id} entry={entry} onOpen={onOpen} noteLines={3} />
						))
					) : (
						<p className="m-0 px-5 py-4 text-muted-foreground text-sm">
							No one from your glossary here.
						</p>
					)}
				</section>
			)}
			{shown.suggested.length > 0 && (
				<section aria-label="Suggested names" data-testid="glossary-suggestions">
					<GlossaryHeading>Suggested names</GlossaryHeading>
					<p className="m-0 px-5 pt-3 text-muted-foreground text-xs">
						Found in what you have read so far.
					</p>
					<ul className="m-0 flex list-none flex-col p-0">
						{shown.suggested.map((name) => (
							<SuggestedName
								key={name.label}
								name={name}
								isAdded={added.includes(name.label)}
								onAdd={() => add(name.label)}
								onDismiss={() => {
									// Its row goes, and with it the focus.
									const button = document.activeElement;
									const row = button?.closest("li");
									const next = row?.nextElementSibling ?? row?.previousElementSibling;
									(
										next?.querySelector<HTMLElement>("button:last-of-type") ?? sectionRef.current
									)?.focus();
									setHeld(null);
									setAdded([]);
									dismissName(bookId, name.label);
									toast.info(`${name.label} dismissed`, {
										action: { label: "Undo", onClick: () => restoreName(bookId, name.label) },
									});
								}}
							/>
						))}
					</ul>
				</section>
			)}
		</div>
	);
}

function SuggestedName({
	name: { label, fullName, mentions },
	isAdded,
	onAdd,
	onDismiss,
}: {
	name: NameSuggestion;
	isAdded: boolean;
	onAdd: () => void;
	onDismiss: () => void;
}) {
	return (
		<li className={`${LIST_ROW} border-border border-b pr-2 pl-5`}>
			<div className="min-w-0 flex-1">
				<p className={`${LIST_ROW_LABEL} m-0 font-semibold [overflow-wrap:anywhere]`}>{label}</p>
				<p className={`${LIST_ROW_SUB} m-0`}>
					{fullName ? `${fullName} · ` : ""}
					{mentions} mentions
				</p>
			</div>
			{/* aria-disabled, not disabled: that would drop the keyboard's place in the list. */}
			<Button
				variant={isAdded ? "ghost" : "outline"}
				size="sm"
				onClick={isAdded ? undefined : onAdd}
				aria-disabled={isAdded || undefined}
				aria-label={isAdded ? `${label} added` : `Add ${label}`}
			>
				{isAdded ? <Check /> : <Plus />}
				{isAdded ? "Added" : "Add"}
			</Button>
			<Button
				variant="ghost"
				size="icon"
				className={cn("text-muted-foreground", isAdded && "invisible")}
				onClick={onDismiss}
				aria-label={`Dismiss ${label}`}
				title="Dismiss"
			>
				<X />
			</Button>
		</li>
	);
}

/** The names up to `readTo`, counted in steps between the reader's own work. */
function useNames(tally: NameTally, readTo: number | null) {
	const [names, setNames] = useState<NameSuggestion[]>([]);
	const hasNames = useRef(false);
	useEffect(() => {
		if (readTo === null) return;
		let timer = setTimeout(step, hasNames.current ? RECOUNT_MS : 0);
		function step() {
			if (!tally.readTo(readTo ?? 0, CHARS_PER_STEP)) {
				timer = setTimeout(step, 0);
				return;
			}
			hasNames.current = true;
			setNames(tally.names());
		}
		return () => clearTimeout(timer);
	}, [tally, readTo]);
	return names;
}
