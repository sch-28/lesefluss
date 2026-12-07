import type { Block } from "@lesefluss/core";
import { Dialog, DialogContent, DialogTitle } from "@lesefluss/ui/dialog";
import { type RefObject, useCallback, useRef, useState } from "react";
import { type BookModel, wordAtOrAfterChar } from "../model/book-model";
import { focusBack } from "./focus-back";
import type { ReaderSession } from "./reader-session";

type Note = { label: string; text: string };

/** The footnote with `id`, wherever it is nested. */
export function footnoteOf(blocks: readonly Block[], id: string): Block | null {
	for (const block of blocks) {
		if (block.kind === "footnote" && block.id === id) return block;
		const nested = block.children && footnoteOf(block.children, id);
		if (nested) return nested;
	}
	return null;
}

function noteFor(model: BookModel, id: string): Note | null {
	const note = footnoteOf(model.markup.blocks, id);
	if (!note || note.kind !== "footnote") return null;
	return { label: note.label ?? "", text: model.text.slice(note.start, note.end).trim() };
}

/**
 * A footnote reference opens its note over the text and moves nothing; an
 * in-book link is a jump, so it browses there and the reader's Back returns.
 */
export function useBookAnchors(
	session: ReaderSession | null,
	hostRef: RefObject<HTMLElement | null>,
) {
	const [note, setNote] = useState<Note | null>(null);
	const focusedBefore = useRef<HTMLElement | null>(null);
	const onAnchor = useCallback(
		(anchor: HTMLAnchorElement) => {
			if (!session) return;
			const ref = anchor.dataset.footnoteRef;
			if (ref !== undefined) {
				const found = noteFor(session.renderer.model, ref);
				if (!found) return;
				const active = anchor.ownerDocument.activeElement;
				focusedBefore.current = active instanceof HTMLElement ? active : null;
				setNote(found);
				return;
			}
			const target = Number(anchor.dataset.target);
			if (!Number.isInteger(target)) return;
			const { wordChars } = session.renderer.model;
			if (wordChars.length === 0) return;
			session.controller.jump(Math.min(wordAtOrAfterChar(wordChars, target), wordChars.length - 1));
		},
		[session],
	);
	const popup = (
		<Dialog open={!!note} onOpenChange={(open) => !open && setNote(null)}>
			<DialogContent
				className="max-h-[70dvh] overflow-auto"
				data-testid="reader-footnote"
				aria-describedby={undefined}
				onCloseAutoFocus={(event) => {
					focusBack(event, hostRef.current, focusedBefore.current);
					focusedBefore.current = null;
				}}
			>
				<DialogTitle>{note?.label ? `Note ${note.label}` : "Note"}</DialogTitle>
				<p className="whitespace-pre-line">{note?.text}</p>
			</DialogContent>
		</Dialog>
	);
	return { onAnchor, popup };
}
