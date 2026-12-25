import type { Book } from "@/services/db/schema";
import { SwitchRow } from "./spread-option-rows";
import { usePageOptions, useSyncsWithBook } from "./use-page-options";

const CROP_HELP = "Trims each page's empty border so the content fills the screen";

/** "Crop margins", in More page options: kept with the book, the file stays as it is; the page stays. */
export function CropRow({ book }: { book: Book }) {
	const { options, change } = usePageOptions(book);
	const syncNote = useSyncsWithBook() ? "Syncs with the book" : null;
	return (
		<SwitchRow
			row="crop-margins"
			title="Crop margins"
			subtitle={syncNote ? `${CROP_HELP}. ${syncNote}` : CROP_HELP}
			checked={options.cropMargins ?? false}
			onCheckedChange={(cropMargins) => change({ cropMargins })}
		/>
	);
}
