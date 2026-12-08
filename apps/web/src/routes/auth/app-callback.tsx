import { Button } from "@lesefluss/ui/button";
import { createFileRoute } from "@tanstack/react-router";
import * as React from "react";
import { GooglePlayBadge } from "~/components/google-play-badge";
import { HandoverCode, useStillHere } from "~/components/handover-code";
import { appAuthCallbackIntentUrl } from "~/lib/store-links";
import { useIsAndroid } from "~/lib/use-is-android";
import { seo } from "~/utils/seo";

// The release app opens this App Link itself (LESE-272). The page shows only where
// the browser kept the link: it moves the fragment's code into the intent for the
// tap and out of the tab's URL, where the app that opened the tab could read it back
// through a toolbar action, and history and error reports would keep it. The root
// leaves analytics off this route.
export const Route = createFileRoute("/auth/app-callback")({
	head: () =>
		seo({
			title: "Returning to Lesefluss",
			isNoindex: true,
		}),
	headers: () => ({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }),
	component: AppCallback,
});

function useHandoff(): { intent: string; code: string } | undefined {
	const [handoff, setHandoff] = React.useState<{ intent: string; code: string }>();
	React.useEffect(() => {
		const params = new URLSearchParams(window.location.hash.slice(1));
		if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
		const code = params.get("code");
		const state = params.get("state");
		if (code && state)
			setHandoff({ intent: appAuthCallbackIntentUrl(params), code: `${code}.${state}` });
	}, []);
	return handoff;
}

function AppCallback() {
	const isAndroid = useIsAndroid();
	const handoff = useHandoff();
	const intent = handoff?.intent;
	const isStillHere = useStillHere();
	// The Android branch resolves only on the client and grows the centred column, which
	// would move everything already painted. Hidden until then, the growth is not a shift.
	const [hasResolved, setHasResolved] = React.useState(false);
	React.useEffect(() => setHasResolved(true), []);

	return (
		<div className="flex min-h-[calc(100vh-8rem)] items-center justify-center px-6 py-16">
			<div
				className={
					hasResolved ? "w-full max-w-sm text-center" : "invisible w-full max-w-sm text-center"
				}
				data-testid="app-callback-card"
			>
				<h1 className="font-bold text-2xl tracking-tight">Returning to Lesefluss…</h1>
				{isAndroid && intent ? (
					<>
						<p className="mt-2 text-muted-foreground text-sm">
							If the app doesn't open automatically, tap the button below.
						</p>
						<Button asChild className="mt-6 w-full">
							<a href={intent}>Open Lesefluss</a>
						</Button>
						{handoff && <HandoverCode code={handoff.code} isPhone isShown={isStillHere} />}
					</>
				) : (
					<p className="mt-2 text-muted-foreground text-sm">
						Start the sign-in again from the Lesefluss app on your phone.
					</p>
				)}
				<div className="mt-8 space-y-3">
					<p className="text-muted-foreground text-sm">No app yet?</p>
					<GooglePlayBadge className="w-full justify-center" />
				</div>
			</div>
		</div>
	);
}
