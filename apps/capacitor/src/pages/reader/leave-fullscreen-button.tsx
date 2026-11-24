import { Button } from "@lesefluss/ui/button";
import { KeyChips } from "@/components/command-palette";

/** The reader header's way out of fullscreen, with the key that also leaves it. */
export function LeaveFullscreenButton({ onLeave }: { onLeave: () => void }) {
	return (
		<Button variant="outline" size="sm" onClick={onLeave} className="mx-1 gap-2">
			Leave fullscreen
			<KeyChips spec="f" />
		</Button>
	);
}
