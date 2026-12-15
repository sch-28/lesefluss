import { Button } from "@lesefluss/ui/button";
import { NotebookPen } from "lucide-react";
import type React from "react";
import { useState } from "react";
import { EntryDialog } from "@/components/entry-dialog";
import { FIELD_LIMITS, textareaClass } from "@/pages/library/book-fields";
import type { BookEndEdits } from "./book-end-edits";

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

/** The book's private notes, written from the end card in a dialog outside the reader's gestures. */
export const EndNote: React.FC<{ edits: BookEndEdits }> = ({ edits }) => {
	const [isOpen, setOpen] = useState(false);
	const [draft, setDraft] = useState("");
	const [isSaving, setSaving] = useState(false);

	const open = () => {
		setDraft(edits.review ?? "");
		setOpen(true);
	};
	const submit = () => {
		setSaving(true);
		edits
			.saveReview(draft.trim() === "" ? null : draft)
			.then(
				() => setOpen(false),
				() => {},
			)
			.finally(() => setSaving(false));
	};

	return (
		// The dialog is portaled, but React still bubbles its events to the end page's swipe-back handlers.
		<fieldset
			aria-label="Notes"
			onPointerDown={stop}
			onPointerUp={stop}
			onWheel={stop}
			onClick={stop}
			data-testid="book-end-note"
		>
			<Button variant="ghost" size="sm" onClick={open}>
				<NotebookPen />
				{edits.review ? "Edit your notes" : "Add notes"}
			</Button>
			<EntryDialog
				open={isOpen}
				onOpenChange={setOpen}
				title="Your notes"
				description="Private, only you see these"
			>
				<form
					className="flex flex-col gap-3"
					onSubmit={(e) => {
						e.preventDefault();
						submit();
					}}
				>
					<textarea
						rows={5}
						aria-label="Your notes"
						maxLength={FIELD_LIMITS.review}
						className={textareaClass}
						value={draft}
						onChange={(e) => setDraft(e.target.value)}
					/>
					<div className="flex gap-2 pt-1 md:justify-end">
						<Button
							type="button"
							variant="outline"
							className="flex-1 md:flex-none"
							onClick={() => setOpen(false)}
						>
							Cancel
						</Button>
						<Button type="submit" disabled={isSaving} className="flex-1 md:flex-none">
							Save
						</Button>
					</div>
				</form>
			</EntryDialog>
		</fieldset>
	);
};
