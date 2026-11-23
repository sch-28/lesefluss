import { Dialog, DialogContent, DialogTitle } from "@lesefluss/ui/dialog";
import { useState } from "react";

export type Zoomed = { src: string; alt: string };

type Props = { image: Zoomed | null; onClose: () => void; onCloseAutoFocus: (e: Event) => void };

export function ImageZoom({ image, onClose, onCloseAutoFocus }: Props) {
	const [isEnlarged, setEnlarged] = useState(false);
	return (
		<Dialog
			open={!!image}
			onOpenChange={(open) => {
				if (open) return;
				setEnlarged(false);
				onClose();
			}}
		>
			<DialogContent
				className="h-dvh max-h-none w-screen max-w-none overflow-auto rounded-none border-0 bg-black p-0 text-white sm:max-w-none"
				data-testid="labs-image-zoom"
				aria-describedby={undefined}
				onCloseAutoFocus={onCloseAutoFocus}
			>
				<DialogTitle className="sr-only">{image?.alt || "Image"}</DialogTitle>
				{image && (
					<button
						type="button"
						className={
							isEnlarged
								? "m-auto block cursor-zoom-out"
								: "flex h-full w-full cursor-zoom-in items-center justify-center"
						}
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
			</DialogContent>
		</Dialog>
	);
}
