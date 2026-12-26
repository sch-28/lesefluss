import { Undo2 } from "lucide-react";
import type React from "react";
import { ImagePickControls } from "../../components/image-pick-controls";
import { prepareBookCoverImage } from "../../services/covers/collection-cover-image";

type Props = {
	/** Whether a cover shows now, so the button says change rather than add. */
	hasCover: boolean;
	/** Whether the form would save a picked picture, so a reset means something. */
	hasCustomCover: boolean;
	/** A new picture, or null to show the file's cover again. */
	onPick: (image: string | null) => void;
};

/** Change or reset a book's cover; the edit form saves the pick with the rest. */
export const BookCoverPicker: React.FC<Props> = ({ hasCover, hasCustomCover, onPick }) => (
	<ImagePickControls
		pickLabel={hasCover ? "Change cover" : "Add cover"}
		hint="Your own JPEG, PNG, WebP or GIF; it is resized and synced."
		prepare={prepareBookCoverImage}
		onPick={onPick}
		reset={hasCustomCover ? { label: "Use the book's cover", icon: Undo2 } : undefined}
		testId="book-cover-file"
	/>
);
