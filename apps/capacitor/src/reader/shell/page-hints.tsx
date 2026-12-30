import type { ComponentProps } from "react";
import { CroppedDrawingsHint } from "./cropped-drawings-hint";
import { DrawHint } from "./draw-hint";

/** The hints over the top of the pages, placed by a line of no height in the flow, as the reader frame is not always positioned. */
export function PageHints(props: ComponentProps<typeof CroppedDrawingsHint>) {
	return (
		<div className="relative z-10 h-0 shrink-0">
			<div className="pointer-events-none absolute top-3 left-1/2 flex w-[min(26rem,calc(100%-1.5rem))] -translate-x-1/2 flex-col gap-2">
				<CroppedDrawingsHint {...props} />
				{props.drawing.isOn && <DrawHint />}
			</div>
		</div>
	);
}
