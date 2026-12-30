import { Button } from "@lesefluss/ui/button";
import {
	Drawer,
	DrawerContent,
	DrawerDescription,
	DrawerHeader,
	DrawerTitle,
} from "@lesefluss/ui/drawer";

/** The sheet a highlight's note is written in, open while `note` is not null; closing it saves. */
export function HighlightNoteDrawer({
	note,
	onChange,
	onSave,
}: {
	note: string | null;
	onChange: (note: string) => void;
	onSave: () => void;
}) {
	return (
		<Drawer open={note !== null} onOpenChange={(open) => !open && onSave()}>
			<DrawerContent>
				<DrawerHeader className="flex flex-row items-center justify-between gap-2">
					<DrawerTitle className="flex-1">Note</DrawerTitle>
					<DrawerDescription className="sr-only">A note on the selected text</DrawerDescription>
					<Button variant="ghost" size="sm" onClick={onSave}>
						Done
					</Button>
				</DrawerHeader>
				<div className="px-5 pb-6">
					<textarea
						// biome-ignore lint/a11y/noAutofocus: the note sheet opens to type the note
						autoFocus
						value={note ?? ""}
						onChange={(e) => onChange(e.target.value)}
						placeholder="Add a note to this highlight…"
						aria-label="Note"
						rows={4}
						className="min-h-24 w-full resize-none rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring/50"
					/>
				</div>
			</DrawerContent>
		</Drawer>
	);
}
