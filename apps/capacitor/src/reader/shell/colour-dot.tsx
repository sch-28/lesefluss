import { markHex } from "../pages/marks/mark-model";

/** On a rim of white paper, so black and a dark blue show on every theme's dock and rail. */
export function ColourDot({ color }: { color: string }) {
	return (
		<span
			aria-hidden
			className="inline-block size-6 rounded-full border-2 border-white ring-1 ring-foreground/40"
			style={{ background: markHex(color) }}
		/>
	);
}
