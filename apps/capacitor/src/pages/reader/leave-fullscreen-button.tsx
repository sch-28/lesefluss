import { IconButton } from "@lesefluss/ui/icon-button";
import { Minimize } from "lucide-react";
import { withKey } from "@/commands/keys";

/** The reader header's way out of fullscreen. */
export function LeaveFullscreenButton({ onLeave }: { onLeave: () => void }) {
	return (
		<IconButton
			aria-label="Leave fullscreen"
			title={withKey("Leave fullscreen", "f")}
			onClick={onLeave}
		>
			<Minimize />
		</IconButton>
	);
}
