import { Button } from "@lesefluss/ui/button";

export type SocialError = "account_not_linked" | "social_failed";

/** Only a known code reaches the page; any other better-auth code shows as a generic failure. */
export function socialError(code: unknown): SocialError | undefined {
	if (code === "account_not_linked") return code;
	return typeof code === "string" && code !== "" ? "social_failed" : undefined;
}

/** Back to this page, where better-auth appends `error=<code>` and the redirect survives. */
export function socialErrorUrl(redirect: string | undefined): string {
	return redirect ? `/login?${new URLSearchParams({ redirect })}` : "/login";
}

/** better-auth refuses to attach Google or Discord to a password account whose email is unverified. */
export function VerifyEmailFirst({ onDismiss }: { onDismiss: () => void }) {
	return (
		<div
			role="alert"
			className="mb-6 rounded-lg border border-border bg-card px-5 py-6 text-center"
			data-testid="verify-email-first"
		>
			<h2 className="font-semibold text-base">Verify your email first</h2>
			<p className="mt-2 text-muted-foreground text-sm">
				An account with this email already exists and its email is not verified yet. Sign in with
				your password and open the link in the verification email. After that, Google and Discord
				sign-in work for this account too.
			</p>
			<p className="mt-3 text-muted-foreground text-xs">
				No verification email? Check your spam folder.
			</p>
			<Button type="button" variant="outline" size="sm" className="mt-5" onClick={onDismiss}>
				Sign in with password
			</Button>
		</div>
	);
}
