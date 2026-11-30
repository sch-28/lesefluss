import { Dialog, DialogContent, DialogTitle } from "@lesefluss/ui/dialog";
import { ViewerClose } from "./viewer-close";
import { Viewing } from "./zoom-viewing";

/** `isInverted`: the page shows the image inverted for its theme, and the viewer opens it so too. */
export type Zoomed = { src: string; alt: string; isInverted: boolean };

type Props = { image: Zoomed | null; onClose: () => void; onCloseAutoFocus: (e: Event) => void };

export function ImageZoom({ image, onClose, onCloseAutoFocus }: Props) {
	return (
		<Dialog open={!!image} onOpenChange={(open) => open || onClose()}>
			<DialogContent
				className="block h-dvh max-h-none w-screen max-w-none overflow-hidden rounded-none border-0 bg-black p-0 text-white sm:max-w-none"
				data-testid="reader-image-zoom"
				aria-describedby={undefined}
				onCloseAutoFocus={onCloseAutoFocus}
				showCloseButton={false}
			>
				<DialogTitle className="sr-only">{image?.alt || "Image"}</DialogTitle>
				{image && <Viewing image={image} />}
				{/* Outside the scroll, so an enlarged image panned anywhere keeps it. */}
				<ViewerClose />
			</DialogContent>
		</Dialog>
	);
}
