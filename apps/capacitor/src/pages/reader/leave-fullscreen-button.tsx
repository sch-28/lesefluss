import { Button } from "@lesefluss/ui/button";
import { KeyChips } from "@/components/command-palette";
import { FINE_POINTER_QUERY, useMediaQuery } from "@/hooks/use-media-query";

/** The reader header's way out of fullscreen, with the key that also leaves it where there is a keyboard. */
export function LeaveFullscreenButton({ onLeave }: { onLeave: () => void }) {
	const hasKeyboard = useMediaQuery(FINE_POINTER_QUERY);
	return (
		<Button variant="outline" size="sm" onClick={onLeave} className="mx-1 gap-2">
			Leave fullscreen
			{hasKeyboard && <KeyChips spec="f" />}
		</Button>
	);
}
