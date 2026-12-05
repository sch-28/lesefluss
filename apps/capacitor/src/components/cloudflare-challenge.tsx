import { Capacitor } from "@capacitor/core";
import { Button } from "@lesefluss/ui/button";
import { cn } from "@lesefluss/ui/utils";
import { ShieldCheck } from "lucide-react";
import type React from "react";
import { CARD_SURFACE } from "@/components/card";
import { PROVIDER_CHALLENGE_URL } from "../pages/explore/web-novels-providers";
import type { ProviderId } from "../services/serial-scrapers";
import { providerLabel } from "../services/serial-scrapers/labels";
import { NativeHttp } from "../services/serial-scrapers/native-http";
import { IS_DESKTOP } from "../utils/platform";

type Props = { onResolved: () => void } & (
	| { provider: ProviderId; providers?: never }
	| { providers: ProviderId[]; provider?: never }
);

export const CloudflareChallenge: React.FC<Props> = (props) => {
	const list = "provider" in props && props.provider ? [props.provider] : (props.providers ?? []);
	if (list.length === 0) return null;
	if (IS_DESKTOP) return <DesktopBlocked providers={list} onRetry={props.onResolved} />;
	if (!Capacitor.isNativePlatform()) return null;

	return (
		<div className={cn(CARD_SURFACE, "flex flex-col gap-2 px-3 py-2")}>
			<div className="flex items-center gap-2 font-semibold text-xs">
				<ShieldCheck className="size-4" />
				Cloudflare verification required
			</div>
			<div className="flex flex-wrap gap-2">
				{list.map((p) => {
					const challengeUrl = PROVIDER_CHALLENGE_URL[p];
					if (!challengeUrl) return null;
					return (
						<Button
							key={p}
							variant="outline"
							size="sm"
							onClick={() => {
								NativeHttp.openChallenge({
									url: challengeUrl,
									userAgent: navigator.userAgent,
								})
									.then(() => props.onResolved())
									.catch(() => {});
							}}
						>
							Verify {p}
						</Button>
					);
				})}
			</div>
		</div>
	);
};

/** The desktop has no challenge page to open: say so, and offer a retry for a block that lifts. */
const DesktopBlocked: React.FC<{ providers: ProviderId[]; onRetry: () => void }> = ({
	providers,
	onRetry,
}) => (
	<div className={cn(CARD_SURFACE, "flex flex-col gap-2 px-3 py-2")}>
		<div className="flex items-center gap-2 font-semibold text-xs">
			<ShieldCheck className="size-4" />
			Cloudflare blocked {providers.map(providerLabel).join(", ")} on this computer
		</div>
		<p className="text-xs opacity-60">Try again later, or open it in the mobile app.</p>
		<div>
			<Button variant="outline" size="sm" onClick={onRetry}>
				Try again
			</Button>
		</div>
	</div>
);
