import { MessageSquare } from "lucide-react";

type Shown = { x: number; y: number };

const placed = (at: Shown) => ({ left: `${at.x * 100}%`, top: `${at.y * 100}%` });

/** The pointed corner sits on the spot; the pin grows into the page's larger half, so no edge clips it. */
function pinCornerClass(at: Shown): string {
	const growsUp = at.y >= 0.5;
	const growsLeft = at.x > 0.5;
	const corner = growsUp
		? growsLeft
			? "rounded-br-sm"
			: "rounded-bl-sm"
		: growsLeft
			? "rounded-tr-sm"
			: "rounded-tl-sm";
	return `${growsUp ? "-translate-y-full" : ""} ${growsLeft ? "-translate-x-full" : ""} ${corner}`;
}

/** Takes no pointer: a tap reaches it through the view's own tap handling, as a link does. */
export function PinMark({
	at,
	count,
	label,
	onOpen,
}: {
	at: Shown;
	count: number;
	label: string;
	onOpen: () => void;
}) {
	return (
		<button
			type="button"
			data-page-pin=""
			aria-label={label}
			className={`pointer-events-none absolute flex items-center gap-1 rounded-full bg-primary px-2 py-1 font-semibold text-2xs text-primary-foreground leading-none shadow-md outline-none focus-visible:ring-2 focus-visible:ring-ring ${pinCornerClass(at)}`}
			style={placed(at)}
			onClick={onOpen}
		>
			<MessageSquare aria-hidden className="size-3" />
			{count}
		</button>
	);
}

/** The spot a comment is being written for. */
export function DraftMark({ at }: { at: Shown }) {
	return (
		<span
			aria-hidden
			data-page-pin-draft=""
			className="pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-primary bg-primary/30 shadow-md ring-2 ring-background"
			style={placed(at)}
		/>
	);
}
