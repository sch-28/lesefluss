import type { PageRotation } from "@lesefluss/core";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import type { Book } from "@/services/db/schema";
import { usePageOptions, useSyncsWithBook } from "./use-page-options";

const ROTATION_OPTIONS = [
	{ value: "0", label: "0°", ariaLabel: "0°, upright" },
	{ value: "90", label: "90°", ariaLabel: "90°, turned right" },
	{ value: "180", label: "180°", ariaLabel: "180°, upside down" },
	{ value: "270", label: "270°", ariaLabel: "270°, turned left" },
] as const satisfies readonly { value: `${PageRotation}`; label: string; ariaLabel: string }[];

/** "Rotation", in More page options: turns every page of the book, kept with it; the page stays. */
export function RotationRow({ book }: { book: Book }) {
	const { options, change } = usePageOptions(book);
	const syncs = useSyncsWithBook();
	return (
		<div className="flex flex-col gap-2" data-appearance-row="rotation">
			<span className="text-muted-foreground text-xs">
				Rotation · {syncs ? "syncs with the book" : "this book"}
			</span>
			<SegmentedControl<`${PageRotation}`>
				aria-label="Rotation"
				value={`${options.rotation ?? 0}`}
				onValueChange={(turn) => change({ rotation: Number(turn) as PageRotation })}
				options={ROTATION_OPTIONS}
			/>
		</div>
	);
}
