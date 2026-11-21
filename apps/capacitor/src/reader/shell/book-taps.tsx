import { Dialog, DialogContent, DialogTitle } from "@lesefluss/ui/dialog";
import { type RefObject, useEffect, useState } from "react";
import { publishLinkOpen } from "@/test-hooks/reader";
import { openLink } from "@/utils/open-link";

type Zoomed = { src: string; alt: string };

/**
 * A tap on a web link opens it outside the reader, as the classic reader does;
 * a tap on a figure opens it full screen. Neither moves the reader: the layouts
 * and the input skip taps on links and images.
 */
export function useBookTaps(hostRef: RefObject<HTMLElement | null>) {
	const [zoomed, setZoomed] = useState<Zoomed | null>(null);
	useEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		// A tap that ends a selection only ends it, as on the classic reader; by the click the selection is gone.
		let hadSelection = false;
		const onPointerDown = () => {
			hadSelection = !document.getSelection()?.isCollapsed;
		};
		const onClick = (event: MouseEvent) => {
			const endsSelection = hadSelection || !document.getSelection()?.isCollapsed;
			hadSelection = false;
			if (endsSelection) {
				event.preventDefault();
				return;
			}
			const target = event.target as Element | null;
			const link = target?.closest<HTMLAnchorElement>("a.lf-link[href]");
			if (link) {
				event.preventDefault();
				if (import.meta.env.DEV) publishLinkOpen(link.href);
				openLink(link.href);
				return;
			}
			const image = target?.closest<HTMLImageElement>("img.lf-image");
			if (image?.src) setZoomed({ src: image.src, alt: image.alt });
		};
		host.addEventListener("pointerdown", onPointerDown, true);
		host.addEventListener("click", onClick);
		return () => {
			host.removeEventListener("pointerdown", onPointerDown, true);
			host.removeEventListener("click", onClick);
		};
	}, [hostRef]);
	return <ImageZoom image={zoomed} onClose={() => setZoomed(null)} />;
}

function ImageZoom({ image, onClose }: { image: Zoomed | null; onClose: () => void }) {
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
