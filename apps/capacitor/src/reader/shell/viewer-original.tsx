import { Contrast } from "lucide-react";

type Props = { isOriginal: boolean; onToggle: (isOriginal: boolean) => void };

/** Beside the viewer's close: an image the page inverts for the theme, shown as in the book or as on the page. */
export function ViewerOriginal({ isOriginal, onToggle }: Props) {
	const label = isOriginal ? "Show as on the page" : "Show original";
	return (
		<button
			type="button"
			aria-label={label}
			title={label}
			onClick={() => onToggle(!isOriginal)}
			className="absolute top-[calc(var(--safe-top)+8px)] right-[calc(var(--safe-right)+60px)] flex size-11 items-center justify-center rounded-full bg-black/70 text-white ring-1 ring-white/50 focus-visible:outline-2 focus-visible:outline-white"
		>
			<Contrast className="size-5" aria-hidden />
		</button>
	);
}
