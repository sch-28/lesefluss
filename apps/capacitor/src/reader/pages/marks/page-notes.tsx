import type { PageRotation } from "@lesefluss/core";
import { IconButton } from "@lesefluss/ui/icon-button";
import { Pencil, Trash2 } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import type { PageMarkColor, PageMarkWidth } from "@/services/db/schema";
import { turnedPoint } from "./mark-coords";
import {
	MARK_COLORS,
	MARK_UNITS,
	MAX_NOTE_CHARS,
	type MarkShape,
	NOTE_FONT_OF_PAGE,
	NOTE_INK,
	type NoteGeom,
	type PageMark,
} from "./mark-model";
import { type Bounds, shownBounds } from "./mark-shapes";
import { editNote, NOTE_ID } from "./mark-tools";
import type { PageDrawing } from "./page-drawing";

type Note = Extract<MarkShape, { kind: "text" }>;
/** A picked mark's buttons go below it when it sits this near the page's top. */
const NEAR_TOP = 0.15;

/** A note's place and size on the shown page: its letters scale with the page, upright whatever its turn. */
function noteBoxStyle(geom: NoteGeom, rotation: PageRotation): CSSProperties {
	const at = turnedPoint(geom.x / MARK_UNITS, geom.y / MARK_UNITS, rotation);
	const unit = rotation === 90 || rotation === 270 ? "cqh" : "cqw";
	const width = `${(geom.w / MARK_UNITS) * 100}${unit}`;
	return {
		left: `min(${at.x * 100}%, calc(100% - ${width}))`,
		top: `${at.y * 100}%`,
		width,
		maxHeight: `${(1 - at.y) * 100}%`,
	};
}

// ui-rules-allow: inline-style-type -- a note is reader content and scales with its page
function notePaperStyle(color: PageMarkColor, width: PageMarkWidth, rotation: PageRotation) {
	const unit = rotation === 90 || rotation === 270 ? "cqh" : "cqw";
	return {
		fontSize: `${NOTE_FONT_OF_PAGE[width] * 100}${unit}`,
		lineHeight: 1.3,
		color: NOTE_INK,
		background: `color-mix(in srgb, ${MARK_COLORS[color]} 22%, white)`,
		borderLeft: `0.2em solid ${MARK_COLORS[color]}`,
		padding: "0.25em 0.45em",
	} satisfies CSSProperties;
}

/** The words show as written: plain text, never markup. */
function NoteBox({
	note,
	id,
	rotation,
	isPicked = false,
	children,
}: {
	note: Note;
	id?: string;
	rotation: PageRotation;
	isPicked?: boolean;
	children?: ReactNode;
}) {
	return (
		<div className="absolute flex flex-col" style={noteBoxStyle(note.geom, rotation)}>
			<div
				{...(id ? { [NOTE_ID]: id } : {})}
				data-testid="page-note"
				className={`overflow-hidden whitespace-pre-wrap break-words rounded-sm shadow-sm [overflow-wrap:anywhere] ${isPicked ? "outline-dashed outline-2 outline-primary outline-offset-2" : ""}`}
				style={notePaperStyle(note.color, note.width, rotation)}
			>
				{note.text}
			</div>
			{children}
		</div>
	);
}

function MarkActions({
	drawing,
	mark,
	isBelow,
}: {
	drawing: PageDrawing;
	mark: PageMark;
	isBelow: boolean;
}) {
	return (
		<div
			role="toolbar"
			aria-label="Picked drawing"
			className={`pointer-events-auto absolute left-0 flex gap-1 rounded-full border border-border bg-background p-0.5 text-foreground shadow-md ${isBelow ? "top-full mt-2" : "bottom-full mb-2"}`}
			data-testid="mark-actions"
		>
			{mark.kind === "text" && (
				<IconButton
					aria-label="Edit text"
					title="Edit text"
					onClick={() => editNote(drawing, mark)}
					data-testid="mark-edit"
				>
					<Pencil aria-hidden />
				</IconButton>
			)}
			<IconButton
				aria-label="Delete drawing"
				title="Delete drawing"
				onClick={() => drawing.marks.remove([mark])}
				data-testid="mark-delete"
			>
				<Trash2 aria-hidden />
			</IconButton>
		</div>
	);
}

const boundsStyle = (bounds: Bounds): CSSProperties => ({
	left: `${bounds.left * 100}%`,
	top: `${bounds.top * 100}%`,
	width: `${(bounds.right - bounds.left) * 100}%`,
	height: `${(bounds.bottom - bounds.top) * 100}%`,
});

function PickedShape({ drawing, mark }: { drawing: PageDrawing; mark: PageMark }) {
	const bounds = shownBounds(mark, drawing.rotation);
	return (
		<div
			className="absolute rounded-sm outline-dashed outline-2 outline-primary outline-offset-[6px]"
			style={boundsStyle(bounds)}
			data-testid="mark-picked"
		>
			<MarkActions drawing={drawing} mark={mark} isBelow={bounds.top < NEAR_TOP} />
		</div>
	);
}

function NoteEditor({ drawing, rotation }: { drawing: PageDrawing; rotation: PageRotation }) {
	const editor = drawing.marks.note();
	if (!editor) return null;
	const { color, width } = editor.style;
	return (
		<div className="absolute flex flex-col" style={noteBoxStyle(editor.geom, rotation)}>
			<textarea
				key={`${editor.markId}:${editor.geom.x}:${editor.geom.y}`}
				// biome-ignore lint/a11y/noAutofocus: the note is written where it was just placed
				autoFocus
				aria-label="Text"
				placeholder="Text"
				maxLength={MAX_NOTE_CHARS}
				defaultValue={editor.text}
				onInput={(event) => drawing.marks.setDraft(event.currentTarget.value)}
				onBlur={() => drawing.marks.closeNote()}
				onKeyDown={(event) => {
					if (event.key !== "Escape") return;
					event.stopPropagation();
					drawing.marks.closeNote();
				}}
				className="pointer-events-auto block min-h-[2.6em] w-full resize-none rounded-sm shadow-md outline-2 outline-primary [field-sizing:content]"
				style={notePaperStyle(color, width, rotation)}
				data-testid="note-editor"
			/>
		</div>
	);
}

/**
 * A page's notes over its drawn marks, its picked mark's outline and buttons, and the note being
 * written; `drawing` is null where the page takes no press.
 */
export function PageNotes({
	index,
	marks,
	live,
	rotation,
	drawing,
}: {
	index: number;
	marks: readonly PageMark[];
	live: MarkShape | null;
	rotation: PageRotation;
	drawing: PageDrawing | null;
}) {
	const editor = drawing?.marks.note();
	const editing = editor?.page === index ? editor : null;
	const picked = drawing?.style.tool === "select" ? drawing.marks.picked() : null;
	const pickedHere = picked && marks.some((mark) => mark.id === picked.id) ? picked : null;
	const notes = marks.filter(
		(mark): mark is PageMark & Note => mark.kind === "text" && mark.id !== editing?.markId,
	);
	if (notes.length === 0 && !editing && !pickedHere && live?.kind !== "text") return null;
	return (
		<div className="absolute inset-0 [container-type:size]">
			{notes.map((note) => (
				<NoteBox
					key={note.id}
					note={note}
					id={note.id}
					rotation={rotation}
					isPicked={note.id === pickedHere?.id}
				>
					{drawing && note.id === pickedHere?.id && (
						<MarkActions
							drawing={drawing}
							mark={note}
							isBelow={
								turnedPoint(note.geom.x / MARK_UNITS, note.geom.y / MARK_UNITS, rotation).y <
								NEAR_TOP
							}
						/>
					)}
				</NoteBox>
			))}
			{live?.kind === "text" && <NoteBox note={live} rotation={rotation} />}
			{drawing && pickedHere && pickedHere.kind !== "text" && (
				<PickedShape drawing={drawing} mark={pickedHere} />
			)}
			{drawing && editing && <NoteEditor drawing={drawing} rotation={rotation} />}
		</div>
	);
}
