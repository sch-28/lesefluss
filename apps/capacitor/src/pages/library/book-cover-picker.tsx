import { Undo2, X } from "lucide-react";
import type React from "react";
import { ImagePickControls } from "../../components/image-pick-controls";
import { prepareBookCoverImage } from "../../services/covers/collection-cover-image";

type Props = {
	/** Whether a cover shows now, so the button says change rather than add. */
	hasCover: boolean;
	/** Whether the form would save a picked picture, so a reset means something. */
	hasCustomCover: boolean;
	/** Whether the book brings its own cover to go back to; without one a reset removes the cover. */
	hasBookCover: boolean;
	/** A new picture, or null to show the file's cover again. */
	onPick: (image: string | null) => void;
};

/** Change or reset a book's cover; the edit form saves the pick with the rest. */
export const BookCoverPicker: React.FC<Props> = ({
	hasCover,
	hasCustomCover,
	hasBookCover,
	onPick,
}) => (
	<ImagePickControls
		pickLabel={hasCover ? "Change cover" : "Add cover"}
		fit="resized"
		prepare={prepareBookCoverImage}
		onPick={onPick}
		reset={
			hasBookCover
				? { label: "Use the book's cover", icon: Undo2, isShown: hasCustomCover }
				: { label: "Remove cover", icon: X, isShown: hasCustomCover }
		}
		testId="book-cover-file"
	/>
);
