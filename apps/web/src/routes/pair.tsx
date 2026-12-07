import { Button } from "@lesefluss/ui/button";
import { createFileRoute } from "@tanstack/react-router";
import * as React from "react";
import { GooglePlayBadge } from "~/components/google-play-badge";
import { takeFragment } from "~/lib/secret-fragment";
import { appPairIntentUrl } from "~/lib/store-links";
import { useIsAndroid } from "~/lib/use-is-android";
import { seo } from "~/utils/seo";

// A pair link opens here when the app did not take it: a camera app's browser, an
// unverified App Link, another platform. The fragment holds the pairing secret: it
// moves into the hand-off intent and out of the tab's URL and history at once. The
// root leaves analytics off this route.
export const Route = createFileRoute("/pair")({
	head: () => seo({ title: "Connect another device · Lesefluss", isNoindex: true }),
	headers: () => ({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }),
	component: PairPage,
});

function useHandoffIntent(): string | null {
	const [intent, setIntent] = React.useState<string | null>(null);
	React.useEffect(() => {
		setIntent(appPairIntentUrl(takeFragment(window.location, window.history)));
	}, []);
	return intent;
}

function PairPage() {
	const isAndroid = useIsAndroid();
	const intent = useHandoffIntent();

	return (
		<div className="flex min-h-[calc(100vh-8rem)] items-center justify-center px-6 py-16">
			<div className="w-full max-w-sm text-center">
				<h1 className="font-bold text-2xl tracking-tight">Connect another device</h1>
				{isAndroid && intent ? (
					<>
						<p className="mt-2 text-muted-foreground text-sm">
							Open this code in the Lesefluss app to carry your storage connections over.
						</p>
						<Button asChild className="mt-6 w-full">
							<a href={intent}>Open in Lesefluss</a>
						</Button>
					</>
				) : (
					<p className="mt-2 text-muted-foreground text-sm">
						Open Lesefluss on this device, go to Settings, Your storage, Connect another device, and
						enter the code the other device shows.
					</p>
				)}
				<p className="mt-2 text-muted-foreground text-sm">
					Both devices need to be signed in to the same Lesefluss account first.
				</p>
				<div className="mt-8 space-y-3">
					<p className="text-muted-foreground text-sm">No app yet?</p>
					<GooglePlayBadge className="w-full justify-center" />
				</div>
			</div>
		</div>
	);
}
