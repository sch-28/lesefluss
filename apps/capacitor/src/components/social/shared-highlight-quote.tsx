import { cn } from "@lesefluss/ui/utils";
import { EyeOff } from "lucide-react";
import { useState } from "react";

/**
 * A highlight as friends see it, on the profile, in the feed and in the share
 * preview. A spoiler keeps its attribution in view and blurs the rest until tapped;
 * the blur is a courtesy, the text is already on the device.
 */
export function SharedHighlightQuote({
	snippet,
	note,
	isSpoiler,
	title,
	author,
	className,
}: {
	snippet: string;
	note: string | null;
	isSpoiler: boolean;
	title: string;
	author: string | null;
	className?: string;
}) {
	const [isRevealed, setIsRevealed] = useState(false);
	const isHidden = isSpoiler && !isRevealed;
	const body = (
		<span className={cn("block", isHidden && "select-none blur-sm")} aria-hidden={isHidden}>
			<span className="block font-serif text-foreground text-sm leading-relaxed">“{snippet}”</span>
			{note && (
				<span className="mt-2 block border-current/15 border-l-2 pl-2 text-muted-foreground text-xs italic">
					{note}
				</span>
			)}
		</span>
	);
	return (
		<div className={cn("rounded-xl bg-muted/60 px-3 py-3", className)}>
			{isHidden ? (
				<button
					type="button"
					className="relative block w-full text-left"
					onClick={() => setIsRevealed(true)}
					data-testid="spoiler-cover"
				>
					{body}
					<span className="absolute inset-0 flex items-center justify-center gap-2 font-medium text-foreground text-xs">
						<EyeOff className="size-3.5" aria-hidden="true" />
						Spoiler · tap to reveal
					</span>
				</button>
			) : (
				body
			)}
			<p className="m-0 mt-2 text-muted-foreground text-xs">
				<span className="font-semibold text-foreground">{title}</span>
				{author && <span className="italic"> · {author}</span>}
			</p>
		</div>
	);
}
