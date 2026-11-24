import { Dialog, DialogContent, DialogTitle } from "@lesefluss/ui/dialog";
import { useState } from "react";
import { ViewerClose } from "./viewer-close";

export type Zoomed = { src: string; alt: string };

type Props = { image: Zoomed | null; onClose: () => void; onCloseAutoFocus: (e: Event) => void };
const FITTED = "flex h-full w-full cursor-zoom-in items-center justify-center";

export function ImageZoom({ image, onClose, onCloseAutoFocus }: Props) {
	const [isEnlarged, setEnlarged] = useState(false);
	const close = () => {
		setEnlarged(false);
		onClose();
	};
	return (
		<Dialog open={!!image} onOpenChange={(open) => open || close()}>
			<DialogContent
				className="block h-dvh max-h-none w-screen max-w-none overflow-hidden rounded-none border-0 bg-black p-0 text-white sm:max-w-none"
				data-testid="labs-image-zoom"
				aria-describedby={undefined}
				onCloseAutoFocus={onCloseAutoFocus}
				showCloseButton={false}
			>
				<DialogTitle className="sr-only">{image?.alt || "Image"}</DialogTitle>
				<div className="h-full w-full overflow-auto">
					{image && (
						<button
							type="button"
							className={isEnlarged ? "m-auto block cursor-zoom-out" : FITTED}
							aria-label={isEnlarged ? "Fit to screen" : "Enlarge"}
							onClick={() => setEnlarged((was) => !was)}
						>
							<img
								src={image.src}
								alt={image.alt}
								draggable={false}
								className={isEnlarged ? "max-w-none" : "max-h-full max-w-full object-contain"}
								style={isEnlarged ? { width: "200vw" } : undefined}
							/>
						</button>
					)}
				</div>
				{/* Outside the scroll, so an enlarged image panned anywhere keeps it. */}
				<ViewerClose />
			</DialogContent>
		</Dialog>
	);
}
