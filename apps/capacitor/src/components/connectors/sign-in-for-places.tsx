import { Link } from "@tanstack/react-router";
import { SYNC_ENABLED } from "@/services/sync/session";

/** Signed out, only this device can hold a book's file: says so in a place picker, with the way to sign in. */
export function SignInForPlaces({ onNavigate }: { onNavigate: () => void }) {
	if (!SYNC_ENABLED) return null;
	return (
		<p className="m-0 border-border border-t py-3 text-muted-foreground text-sm">
			You're signed out, so files stay on this device.{" "}
			<Link
				to="/tabs/settings/sync"
				onClick={onNavigate}
				className="touch-hit text-primary underline"
			>
				Sign in
			</Link>{" "}
			to keep them in Lesefluss cloud or your own storage.
		</p>
	);
}
