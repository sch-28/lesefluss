import { Button } from "@lesefluss/ui/button";
import { Navigate, useRouter } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { useCallback, useState } from "react";
import { InstallGuide, installGuideActions } from "@/components/install-guide/install-guide";
import { PageContainer } from "@/components/page-container";
import { installGuideKind } from "@/utils/platform";

const FOOTER_BUTTON = "w-full md:mx-auto md:flex md:w-fit";

/** The Add to Home Screen guide on its own, for a visitor past onboarding: at launch until dismissed, and from Settings. */
export default function InstallPage() {
	const router = useRouter();
	const [canGoBack] = useState(() => router.history.canGoBack());
	const kind = installGuideKind();

	const leave = useCallback(() => {
		if (canGoBack) router.history.back();
		else router.navigate({ to: "/tabs/library", replace: true });
	}, [canGoBack, router]);

	// "/" rather than the library: a Home Screen app opened on this URL still gets onboarding.
	if (!kind) return <Navigate to="/" replace />;
	const { primary, secondary } = installGuideActions(kind, leave);

	return (
		<div className="flex h-[100dvh] flex-col bg-background pt-[var(--safe-top)] pb-[var(--safe-bottom)] text-foreground">
			<div className="px-6">
				<PageContainer width="flow" className="flex h-12 items-center md:h-16">
					{canGoBack && (
						<Button variant="ghost" size="sm" onClick={leave} aria-label="Back">
							<ChevronLeft className="size-4" />
							Back
						</Button>
					)}
				</PageContainer>
			</div>
			<main className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6">
				<PageContainer width="flow" className="my-auto">
					<InstallGuide kind={kind} />
				</PageContainer>
			</main>
			<div className="border-border border-t bg-background/95 px-6 py-4 backdrop-blur">
				<PageContainer width="flow" className="flex flex-col gap-2">
					<Button className={FOOTER_BUTTON} onClick={primary.onClick}>
						{primary.label}
					</Button>
					<Button variant="outline" className={FOOTER_BUTTON} onClick={secondary.onClick}>
						{secondary.label}
					</Button>
				</PageContainer>
			</div>
		</div>
	);
}
