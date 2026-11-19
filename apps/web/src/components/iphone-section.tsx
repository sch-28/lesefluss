import { Button } from "@lesefluss/ui/button";

const iphoneSteps = [
	"Open the web app in Safari",
	"Tap Share, then Add to Home Screen",
	"Open Lesefluss from your Home Screen",
];

// Keep in step with webLimitations() in apps/capacitor/src/components/web-limitations.tsx.
const iphoneLimitations = [
	"rsvpnano device",
	"Listening in the background and on the lock screen",
	"Reading reminders and notifications",
	"Turning pages with the volume keys",
	"Scanning a folder for books",
];

/** `install=ios` makes the web app show its Add to Home Screen guide even if it was dismissed before. */
const IPHONE_APP_HREF = "/app/?install=ios";

/** How an iPhone gets Lesefluss: the web app on the Home Screen, and what it lacks there. */
export function IphoneSection() {
	return (
		<section id="iphone" className="border-border border-t py-20">
			<div className="mx-auto max-w-5xl px-6">
				<p className="mb-3 font-semibold text-muted-foreground text-xs uppercase tracking-widest">
					iPhone and iPad
				</p>
				<h2 className="mb-5 font-bold text-2xl">Add Lesefluss to your Home Screen</h2>
				<p className="mb-8 max-w-xl text-muted-foreground leading-relaxed">
					There is no App Store app. The web app goes on your Home Screen instead: it opens full
					screen like an app, works offline and keeps your library safe. Books added in a Safari tab
					stay in that tab, so add it first, or sign in to sync.
				</p>
				<div className="grid gap-6 sm:grid-cols-2">
					<div className="rounded-xl border border-border bg-card p-5">
						<h3 className="mb-3 font-semibold">How to add it</h3>
						<ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
							{iphoneSteps.map((step) => (
								<li key={step}>{step}</li>
							))}
						</ol>
					</div>
					<div className="rounded-xl border border-border bg-card p-5">
						<h3 className="mb-3 font-semibold">Not on iPhone</h3>
						<ul className="flex list-disc flex-col gap-2 pl-5 text-sm">
							{iphoneLimitations.map((item) => (
								<li key={item}>{item}</li>
							))}
						</ul>
					</div>
				</div>
				<Button asChild className="mt-8 px-6 font-semibold">
					<a href={IPHONE_APP_HREF}>Open the web app</a>
				</Button>
			</div>
		</section>
	);
}
