import { Button } from "@lesefluss/ui/button";
import { Section } from "@/components/section-header";
import { useSyncContext } from "@/contexts/sync-context";
import { IS_WEB_BUILD, SYNC_ENABLED, webSignInHref } from "@/services/sync";
import { SignInOptions } from "./sign-in-options";

/** A signed-out screen's "Sign in" section: what an account gives here, and the ways in. */
export function SignInPanel({ benefit }: { benefit: string }) {
	const { syncError } = useSyncContext();
	return (
		<Section
			title="Sign in"
			subtitle={SYNC_ENABLED ? benefit : "This build has no Lesefluss account support."}
		>
			{syncError && <p className="m-0 pb-3 text-destructive text-sm">{syncError}</p>}
			{SYNC_ENABLED &&
				(IS_WEB_BUILD ? (
					<Button asChild className="w-full md:w-fit">
						<a
							href={webSignInHref(window.location.pathname + window.location.search)}
							target="_top"
							rel="noreferrer"
						>
							Sign in
						</a>
					</Button>
				) : (
					<SignInOptions />
				))}
		</Section>
	);
}
