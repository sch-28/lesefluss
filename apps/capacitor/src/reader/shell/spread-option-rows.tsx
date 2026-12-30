import { Switch } from "@lesefluss/ui/switch";
import { useId } from "react";
import type { Book } from "@/services/db/schema";
import { usePageOptions, useSyncsWithBook } from "./use-page-options";

const OFFSET_HELP = "Pairs the pages one later, when a spread shows as two halves";

/** "Cover on its own" and "Offset", in More page options: they pair pages only in Double. */
export function SpreadRows({ book }: { book: Book }) {
	const { options, change } = usePageOptions(book);
	const syncNote = useSyncsWithBook() ? "Syncs with the book" : null;
	return (
		<>
			<SwitchRow
				row="cover-alone"
				title="Cover on its own"
				subtitle={syncNote}
				checked={options.coverAlone}
				onCheckedChange={(coverAlone) => change({ coverAlone })}
			/>
			<SwitchRow
				row="spread-offset"
				title="Offset by one page"
				subtitle={syncNote ? `${OFFSET_HELP}. ${syncNote}` : OFFSET_HELP}
				checked={options.offset ?? false}
				onCheckedChange={(offset) => change({ offset })}
			/>
		</>
	);
}

export function SwitchRow({
	row,
	title,
	subtitle,
	checked,
	onCheckedChange,
}: {
	row: string;
	title: string;
	subtitle: string | null;
	checked: boolean;
	onCheckedChange: (value: boolean) => void;
}) {
	const id = useId();
	return (
		<label
			htmlFor={id}
			className="flex min-h-11 cursor-pointer items-center justify-between gap-3"
			data-appearance-row={row}
		>
			<span className="flex min-w-0 flex-col">
				<span className="text-sm">{title}</span>
				{subtitle && <span className="text-muted-foreground text-xs">{subtitle}</span>}
			</span>
			<Switch id={id} checked={checked} onCheckedChange={onCheckedChange} aria-label={title} />
		</label>
	);
}
