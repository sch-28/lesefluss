import { type PointerEvent, type RefObject, useEffect, useRef, useState } from "react";
import { copySelection } from "@/pages/reader/copy-selection";
import DictionaryModal from "@/pages/reader/dictionary-modal";
import { lookupText } from "@/pages/reader/lookup-text";
import SelectionToolbar from "@/pages/reader/selection-toolbar";
import { placeHandle, placeToolbar } from "@/pages/reader/toolbar-position";
import { markBarPress } from "./bar-presses";
import { usePageHighlightBar } from "./page-highlight-bar";
import type { PageText } from "./page-text";
import { clientRectsOf, type PageSelection, spanOf, wordNear } from "./page-text-layer";
import { textOfWords } from "./page-words";

/** A handle's finger is on the circle under the word's bar: the word is this far above it. */
const HANDLE_REACH_PX = 24;

/** An open selection's toolbar (highlight, Copy, Look up) and the handles that move its ends along the page's lines. */
export function PageSelectionBar({
	text,
	host,
	selection,
	onChange,
	onClose,
}: {
	text: PageText;
	host: RefObject<HTMLElement | null>;
	selection: PageSelection;
	onChange: (next: PageSelection) => void;
	onClose: () => void;
}) {
	const [lookup, setLookup] = useState<string | null>(null);
	const toolbarRef = useRef<HTMLDivElement>(null);
	const startRef = useRef<HTMLDivElement>(null);
	const endRef = useRef<HTMLDivElement>(null);
	const grabbed = useRef<{ id: number; edge: "start" | "end" } | null>(null);
	const { page } = selection;
	const { start, end } = spanOf(selection);
	const words = text.words(page) ?? [];
	const chosen = textOfWords(words, start, end);
	const highlight = usePageHighlightBar(text, selection, words, onClose);
	const isCovered = lookup !== null || highlight.isNoteOpen;
	const keep = useRef(false);
	keep.current = isCovered;

	// The page moves by transform (a pinch, a pan, a turn drag) and by scroll, firing nothing to
	// listen to: the bar follows it every frame while it is open.
	useEffect(() => {
		let frame = 0;
		const place = () => {
			frame = requestAnimationFrame(place);
			const box = host.current?.getBoundingClientRect();
			const first = clientRectsOf(host.current, text, page, start)[0];
			const last = clientRectsOf(host.current, text, page, end).at(-1);
			const isShown = box && first && last && last.bottom > box.top && first.top < box.bottom;
			if (!isShown && !keep.current && !grabbed.current) return onClose();
			placeHandle(startRef.current, isShown ? first : undefined, "start");
			placeHandle(endRef.current, isShown ? last : undefined, "end");
			const toolbar = toolbarRef.current;
			if (!toolbar) return;
			toolbar.style.visibility = isShown ? "" : "hidden";
			if (isShown) placeToolbar(toolbar, first, last);
		};
		place();
		return () => cancelAnimationFrame(frame);
	}, [host, text, page, start, end, onClose]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape" && !keep.current) onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);

	const grab = (edge: "start" | "end") => (event: PointerEvent<HTMLDivElement>) => {
		// The page's own pointers must not see it: a handle is not a tap, a turn or a pan.
		event.stopPropagation();
		event.preventDefault();
		try {
			event.currentTarget.setPointerCapture(event.pointerId);
		} catch {
			return;
		}
		grabbed.current = { id: event.pointerId, edge };
		onChange({ ...selection, moving: true });
	};
	const drag = (event: PointerEvent<HTMLDivElement>) => {
		const held = grabbed.current;
		if (!held || held.id !== event.pointerId) return;
		event.stopPropagation();
		const at = { x: event.clientX, y: event.clientY - HANDLE_REACH_PX };
		const word = wordNear(host.current, text, page, at);
		if (word === null) return;
		const fixed = held.edge === "start" ? end : start;
		if (word !== selection.focus || fixed !== selection.anchor)
			onChange({ page, anchor: fixed, focus: word, moving: true });
	};
	const letGo = (event: PointerEvent<HTMLDivElement>) => {
		if (grabbed.current?.id !== event.pointerId) return;
		event.stopPropagation();
		grabbed.current = null;
		onChange({ ...selection, moving: false });
	};
	const handle = (edge: "start" | "end", ref: RefObject<HTMLDivElement | null>) => (
		<div
			ref={ref}
			className={`selection-handle selection-handle--${edge}`}
			style={{ display: "none" }}
			data-testid={`selection-handle-${edge}`}
			onPointerDown={grab(edge)}
			onPointerMove={drag}
			onPointerUp={letGo}
			onPointerCancel={letGo}
		/>
	);
	return (
		<div
			className="contents"
			onPointerDown={markBarPress}
			onPointerMove={markBarPress}
			onPointerUp={markBarPress}
			onPointerCancel={markBarPress}
		>
			<div data-selection-bar className={isCovered ? "invisible" : undefined}>
				<SelectionToolbar
					ref={toolbarRef}
					{...highlight.toolbar}
					onCopy={() => {
						void copySelection(chosen);
						onClose();
					}}
					onLookup={() => setLookup(lookupText(chosen) || null)}
				/>
				{/* A highlight running on past the page keeps its ends: a handle here would cut it to the page. */}
				{selection.opened?.isWhole !== false && handle("start", startRef)}
				{selection.opened?.isWhole !== false && handle("end", endRef)}
			</div>
			<DictionaryModal word={lookup} lang={text.lang} onClose={() => setLookup(null)} />
			{highlight.drawer}
		</div>
	);
}
