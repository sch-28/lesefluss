import { Switch } from "@lesefluss/ui/switch";
import { useId } from "react";
import type { Book } from "@/services/db/schema";
import { usePageOptions } from "./use-page-options";

/** "Cover on its own" and "Offset", in More page options: they sync with the book and pair pages only in Double. */
export function SpreadRows({ book }: { book: Book }) {
	const { options, change } = usePageOptions(book);
	return (
		<>
			<SwitchRow
				row="cover-alone"
				title="Cover on its own"
				checked={options.coverAlone}
				onCheckedChange={(coverAlone) => change({ coverAlone })}
			/>
			<SwitchRow
				row="spread-offset"
				title="Offset by one page"
				checked={options.offset ?? false}
				onCheckedChange={(offset) => change({ offset })}
			/>
		</>
	);
}

function SwitchRow({
	row,
	title,
	checked,
	onCheckedChange,
}: {
	row: string;
	title: string;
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
				<span className="text-muted-foreground text-xs">Syncs with the book</span>
			</span>
			<Switch id={id} checked={checked} onCheckedChange={onCheckedChange} aria-label={title} />
		</label>
	);
}
