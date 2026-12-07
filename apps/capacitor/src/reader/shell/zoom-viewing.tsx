import { useState } from "react";
import type { Zoomed } from "./image-zoom";
import { ViewerOriginal } from "./viewer-original";

const FITTED = "flex h-full w-full cursor-zoom-in items-center justify-center";

/** Mounted per viewing, so the size and the original switch start afresh each time. */
export function Viewing({ image }: { image: Zoomed }) {
	const [isEnlarged, setEnlarged] = useState(false);
	const [isOriginal, setOriginal] = useState(false);
	const isShownInverted = image.isInverted && !isOriginal;
	return (
		<>
			<div className="h-full w-full overflow-auto">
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
						style={{
							width: isEnlarged ? "200vw" : undefined,
							filter: isShownInverted ? "invert(1)" : undefined,
						}}
					/>
				</button>
			</div>
			{image.isInverted && <ViewerOriginal isOriginal={isOriginal} onToggle={setOriginal} />}
		</>
	);
}
