import { cn } from "@lesefluss/ui/utils";
import { Share, ShieldCheck, SquarePlus } from "lucide-react";
import type React from "react";
import { CARD_TILE } from "@/components/card";
import { toast } from "@/components/toast";
import { StepHeader } from "@/pages/onboarding/step-header";
import { queryHooks } from "@/services/db/hooks";
import { copyToClipboard } from "@/utils/clipboard";
import { dismissInstallGuide } from "./dismissal";

export type InstallGuideKind = "safari" | "other";

type Action = { label: string; onClick: () => void | Promise<void> };

const appUrl = () => `${window.location.origin}${import.meta.env.BASE_URL}`;

/** The two footer buttons; every way past the guide remembers the dismissal, except copying the link. */
export function installGuideActions(
	kind: InstallGuideKind,
	onDone: () => void,
): { primary: Action; secondary: Action } {
	const leave = () => {
		dismissInstallGuide();
		onDone();
	};
	if (kind === "other") {
		return {
			primary: {
				label: "Copy link",
				onClick: async () => {
					if (await copyToClipboard(appUrl())) toast.success("Link copied. Open it in Safari.");
					else toast.error("Couldn't copy the link");
				},
			},
			secondary: { label: "Continue here", onClick: leave },
		};
	}
	return {
		primary: { label: "I added it", onClick: leave },
		secondary: { label: "Continue in Safari anyway", onClick: leave },
	};
}

const SAFE_LINE = "It opens full screen like an app, works offline and keeps your library safe.";
const EVICTION_LINE =
	"Books added in a Safari tab stay in the tab, and Safari can clear them after a week without use. Sign in to sync them to the app.";
const OTHER_TAB_LINE = "Books added here stay in this browser. Sign in to sync them to the app.";

const STEPS: {
	title: string;
	hint?: string;
	icon?: React.ComponentType<{ className?: string }>;
}[] = [
	{ title: "Tap Share", hint: "In Safari's toolbar, or under ⋯", icon: Share },
	{
		title: "Add to Home Screen",
		hint: "Scroll down or tap View More if it isn't listed",
		icon: SquarePlus,
	},
	{ title: "Open Lesefluss from the Home Screen" },
];

export function InstallGuide({ kind }: { kind: InstallGuideKind }) {
	const { data, isPending } = queryHooks.useBooks();
	const hasBooks = (data?.books.length ?? 0) > 0;

	if (kind === "other") {
		return (
			<StepHeader
				title="Open this page in Safari"
				description={`To add Lesefluss to your Home Screen and keep your library safe, open ${appUrl().replace(/^https?:\/\//, "")} in Safari, where adding it works best. ${OTHER_TAB_LINE}`}
			/>
		);
	}

	// The picture and the data note differ in height; showing either before the books load shifts the layout.
	if (isPending) return null;

	return (
		<div className="flex flex-col" data-testid="install-guide">
			<StepHeader
				title="Add Lesefluss to your Home Screen"
				description={hasBooks ? SAFE_LINE : `${SAFE_LINE} ${EVICTION_LINE}`}
			/>
			{hasBooks ? (
				<div
					className={cn(CARD_TILE, "mt-6 flex items-start gap-3 text-muted-foreground text-sm")}
					data-testid="install-guide-data-note"
				>
					<ShieldCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
					<p className="m-0">
						<span className="font-medium text-foreground">Already added books in Safari?</span> They
						stay in this tab and do not move to the Home Screen app. Sign in to sync them over.
					</p>
				</div>
			) : (
				<HomeScreenPicture />
			)}
			<ol className="m-0 mt-6 flex list-none flex-col gap-3 p-0">
				{STEPS.map((step, i) => (
					<li key={step.title} className="flex items-start gap-3">
						<span className="w-4 shrink-0 font-semibold text-primary tabular-nums">{i + 1}</span>
						<span className="flex flex-col">
							<span className="inline-flex items-center gap-2 font-medium">
								{step.title}
								{step.icon && <step.icon className="size-4 text-muted-foreground" aria-hidden />}
							</span>
							{step.hint && <span className="text-muted-foreground text-xs">{step.hint}</span>}
						</span>
					</li>
				))}
			</ol>
		</div>
	);
}

/** A Home Screen with Lesefluss on it and Safari's Share button, drawn rather than an image so no long-press can grab it. */
function HomeScreenPicture() {
	return (
		<div
			className="relative mx-auto mt-6 h-48 w-40 rounded-3xl border-2 border-foreground/70 bg-card"
			aria-hidden
		>
			<div className="absolute inset-x-4 top-5 grid grid-cols-4 gap-2">
				{Array.from({ length: 8 }, (_, i) => (
					<span
						// biome-ignore lint/suspicious/noArrayIndexKey: decorative tiles
						key={i}
						className={
							i === 3
								? "aspect-square rounded-md bg-primary ring-4 ring-primary/25"
								: "aspect-square rounded-md bg-muted"
						}
					/>
				))}
			</div>
			<div className="absolute inset-x-3 bottom-3 flex h-7 items-center justify-center rounded-lg bg-muted">
				<Share className="size-4 text-primary" />
			</div>
		</div>
	);
}
