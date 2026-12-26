/**
 * GlossaryEntryModal: bottom drawer for viewing / editing one glossary entry.
 *
 * Auto-saves label + notes on blur and on close; instant save on color/scope changes.
 * "Available in all books" toggle flips bookId between the current book and null.
 * Jump buttons close the drawer and seek the reader. Delete removes and closes.
 */

import { Button } from "@lesefluss/ui/button";
import {
	Drawer,
	DrawerContent,
	DrawerDescription,
	DrawerHeader,
	DrawerTitle,
} from "@lesefluss/ui/drawer";
import { InputHitArea } from "@lesefluss/ui/input";
import { Switch } from "@lesefluss/ui/switch";
import { cn } from "@lesefluss/ui/utils";
import { Trash2, X } from "lucide-react";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { ImagePickControls } from "../../components/image-pick-controls";
import { toast } from "../../components/toast";
import { prepareGlossaryImage } from "../../services/covers/collection-cover-image";
import type { GlossaryEntry } from "../../services/db/schema";
import GlossaryAvatar, { colorFromLabel } from "./glossary-avatar";

const GLOSSARY_PALETTE: { name: string; value: string }[] = [
	{ name: "auto", value: "" },
	{ name: "red", value: "#E57373" },
	{ name: "orange", value: "#FFB74D" },
	{ name: "yellow", value: "#FFEB3B" },
	{ name: "lime", value: "#DCE775" },
	{ name: "green", value: "#81C784" },
	{ name: "teal", value: "#4DB6AC" },
	{ name: "cyan", value: "#4DD0E1" },
	{ name: "blue", value: "#64B5F6" },
	{ name: "indigo", value: "#7986CB" },
	{ name: "purple", value: "#BA68C8" },
	{ name: "pink", value: "#F06292" },
	{ name: "brown", value: "#A1887F" },
];

export interface GlossaryEntryModalProps {
	entry: GlossaryEntry | null;
	/** Null outside a book (library search): no scope switch and no mention jumps. */
	currentBookId: string | null;
	firstMentionContext: { before: string; match: string; after: string } | null;
	onClose: () => void;
	onSave: (
		id: string,
		patch: Partial<
			Pick<GlossaryEntry, "label" | "notes" | "color" | "bookId" | "hideMarker" | "image">
		>,
	) => void;
	onDelete: (id: string) => void;
	onJumpFirst: (label: string) => void;
	onJumpNext: (label: string) => void;
	/** Where focus goes when it closes; the default is the element focused before it opened. */
	onCloseAutoFocus?: (event: Event) => void;
}

const GlossaryEntryModal: React.FC<GlossaryEntryModalProps> = ({
	entry,
	currentBookId,
	firstMentionContext,
	onClose,
	onSave,
	onDelete,
	onJumpFirst,
	onJumpNext,
	onCloseAutoFocus,
}) => {
	const [label, setLabel] = useState("");
	const [notes, setNotes] = useState("");
	const [color, setColor] = useState("");
	const [isGlobal, setIsGlobal] = useState(false);
	const [hideMarker, setHideMarker] = useState(false);
	// Tap-to-edit: label renders as plain text by default so the input isn't the
	// first focusable child (radix focus trap auto-focuses on present, popping the
	// keyboard). Drafts go straight into edit mode since label starts empty.
	const [isEditingLabel, setIsEditingLabel] = useState(false);
	const labelInputRef = useRef<HTMLInputElement>(null);
	const saved = useRef<{ label: string; notes: string | null }>({ label: "", notes: null });

	// Re-seed only when a different entry opens; keep in-progress edits otherwise.
	// biome-ignore lint/correctness/useExhaustiveDependencies: entry?.id is the intentional narrow dep
	useEffect(() => {
		if (entry) {
			saved.current = { label: entry.label, notes: entry.notes };
			setLabel(entry.label);
			setNotes(entry.notes ?? "");
			setColor(entry.color);
			setIsGlobal(entry.bookId === null);
			setHideMarker(entry.hideMarker);
			setIsEditingLabel(entry.label.length === 0);
		}
	}, [entry?.id]);

	useEffect(() => {
		if (isEditingLabel) labelInputRef.current?.focus();
	}, [isEditingLabel]);

	const effectiveLabel = label || entry?.label || "";
	const effectiveColor = color || colorFromLabel(effectiveLabel);

	const commitLabel = (target = entry) => {
		setIsEditingLabel(false);
		if (!target) return;
		const trimmed = label.trim();
		if (!trimmed || trimmed === saved.current.label) return;
		saved.current.label = trimmed;
		onSave(target.id, { label: trimmed });
	};

	const commitNotes = (target = entry) => {
		if (!target) return;
		const next = notes.trim() ? notes : null;
		if (next === saved.current.notes) return;
		saved.current.notes = next;
		onSave(target.id, { notes: next });
	};

	// Android back closes the sheet without blurring its field, and a blur during the exit sees no entry.
	const shown = useRef(entry);
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs on open/close only; the commits read this render's drafts
	useEffect(() => {
		const closed = shown.current;
		shown.current = entry;
		if (closed && !entry) {
			commitLabel(closed);
			commitNotes(closed);
		}
	}, [entry]);

	const handlePicturePick = (target: GlossaryEntry, image: string | null) => {
		onSave(target.id, { image });
		const previous = target.image;
		if (image !== null || !previous) return;
		toast.success("Picture removed", {
			action: { label: "Undo", onClick: () => onSave(target.id, { image: previous }) },
		});
	};

	const handleColorChange = (next: string) => {
		if (!entry) return;
		setColor(next);
		onSave(entry.id, { color: next || colorFromLabel(effectiveLabel) });
	};

	const handleScopeChange = (nextGlobal: boolean) => {
		if (!entry || currentBookId === null) return;
		setIsGlobal(nextGlobal);
		onSave(entry.id, { bookId: nextGlobal ? null : currentBookId });
	};

	const handleHideMarkerChange = (next: boolean) => {
		if (!entry) return;
		setHideMarker(next);
		onSave(entry.id, { hideMarker: next });
	};

	const handleDelete = () => {
		if (!entry) return;
		shown.current = null;
		onDelete(entry.id);
		onClose();
	};

	return (
		<Drawer
			open={!!entry}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<DrawerContent onCloseAutoFocus={onCloseAutoFocus}>
				<DrawerHeader>
					<DrawerTitle>Glossary entry</DrawerTitle>
					<DrawerDescription className="sr-only">
						A name or term with your note on it, shown wherever it appears
					</DrawerDescription>
				</DrawerHeader>

				<div className="flex flex-col gap-4 overflow-y-auto px-5 pb-6">
					<div className="flex items-center gap-3">
						<GlossaryAvatar
							label={effectiveLabel}
							color={effectiveColor}
							image={entry?.image}
							size={48}
						/>
						{isEditingLabel ? (
							<InputHitArea className="min-w-0 flex-1">
								<input
									ref={labelInputRef}
									type="text"
									value={label}
									onChange={(e) => setLabel(e.target.value)}
									onBlur={() => commitLabel()}
									placeholder="Name"
									className="w-full border-border border-b bg-transparent py-1 text-foreground text-lg outline-none focus:border-foreground"
								/>
							</InputHitArea>
						) : (
							<button
								type="button"
								className="flex-1 truncate text-left font-semibold text-foreground text-lg"
								onClick={() => setIsEditingLabel(true)}
							>
								{effectiveLabel || "Untitled"}
							</button>
						)}
						<button
							type="button"
							onClick={handleDelete}
							aria-label="Delete entry"
							className="inline-flex size-9 items-center justify-center rounded-md text-destructive transition-colors hover:bg-destructive/10"
						>
							<Trash2 className="size-5" />
						</button>
					</div>

					{firstMentionContext && (
						<blockquote className="m-0 border-border border-l-2 pl-3 text-muted-foreground text-sm italic">
							...{firstMentionContext.before}
							<mark className="bg-mark px-0.5 not-italic">{firstMentionContext.match}</mark>
							{firstMentionContext.after}...
						</blockquote>
					)}

					{/* A picture covers the colour in every marker, so a swatch would change nothing visible (L-51). */}
					{!entry?.image && (
						<div className="flex flex-wrap gap-2">
							{GLOSSARY_PALETTE.map((c) => {
								const isActive = (c.value === "" && color === "") || color === c.value;
								return (
									<button
										key={c.name}
										type="button"
										className={cn(
											"size-7 rounded-full border-2 transition-transform",
											isActive ? "scale-110 border-foreground" : "border-border",
										)}
										style={{
											background: c.value === "" ? colorFromLabel(effectiveLabel) : c.value,
										}}
										onClick={() => handleColorChange(c.value)}
										aria-label={`Color ${c.name}`}
									/>
								);
							})}
						</div>
					)}

					{entry && (
						<GlossaryImagePicker
							hasImage={!!entry.image}
							onPick={(image) => handlePicturePick(entry, image)}
						/>
					)}

					{currentBookId !== null && (
						<div className="flex items-start justify-between gap-3 border-border border-b py-3">
							{/* ui-rules-allow: off-grid-spacing -- the reader stays as it is (LESE-215) */}
							<div className="flex flex-col gap-0.5">
								<span className="font-medium text-foreground text-sm">Available in all books</span>
								<span className="text-muted-foreground text-xs">
									Highlight this term in every book, not just the current one.
								</span>
							</div>
							<Switch
								checked={isGlobal}
								onCheckedChange={handleScopeChange}
								aria-label="Global glossary entry"
							/>
						</div>
					)}

					<div className="flex items-start justify-between gap-3 border-border border-b py-3">
						{/* ui-rules-allow: off-grid-spacing -- the reader stays as it is (LESE-215) */}
						<div className="flex flex-col gap-0.5">
							<span className="font-medium text-foreground text-sm">Hide marker</span>
							<span className="text-muted-foreground text-xs">
								Don't show the colored marker next to this term. Tapping still opens the entry.
							</span>
						</div>
						<Switch
							checked={hideMarker}
							onCheckedChange={handleHideMarkerChange}
							aria-label="Hide marker for this entry"
						/>
					</div>

					<textarea
						value={notes}
						onChange={(e) => setNotes(e.target.value)}
						onBlur={() => commitNotes()}
						placeholder="Notes…"
						rows={3}
						className="min-h-20 w-full resize-none rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring/50"
					/>

					{/* Jump buttons disabled when label has no mention in current book. */}
					{currentBookId !== null && (
						<div className="flex flex-col gap-2">
							<Button
								variant="outline"
								disabled={!firstMentionContext}
								onClick={() => {
									onJumpFirst(effectiveLabel);
									onClose();
								}}
							>
								Jump to first mention
							</Button>
							<Button
								variant="outline"
								disabled={!firstMentionContext}
								onClick={() => {
									onJumpNext(effectiveLabel);
									onClose();
								}}
							>
								Jump to next mention
							</Button>
						</div>
					)}
				</div>
			</DrawerContent>
		</Drawer>
	);
};

/** A picture for the entry, cropped square; it replaces the initials in every marker. */
const GlossaryImagePicker: React.FC<{
	hasImage: boolean;
	onPick: (image: string | null) => void;
}> = ({ hasImage, onPick }) => (
	<ImagePickControls
		pickLabel={hasImage ? "Change picture" : "Add picture"}
		fit="cropped square"
		prepare={prepareGlossaryImage}
		onPick={onPick}
		reset={{ label: "Remove picture", icon: X, isShown: hasImage }}
		testId="glossary-image-file"
	/>
);

export default GlossaryEntryModal;
