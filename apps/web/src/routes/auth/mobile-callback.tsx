import { Button } from "@lesefluss/ui/button";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import * as React from "react";
import { z } from "zod";
import { auth } from "~/lib/auth";
import { buildMobileDeepLink, mobileCallbackBase, mobileCallbackPath } from "~/lib/mobile-callback";
import { seo } from "~/utils/seo";

const MobileSearchSchema = z.object({ state: z.string().optional(), app: z.string().optional() });
type MobileSearch = z.infer<typeof MobileSearchSchema>;

// The app check runs here, not in beforeLoad: its server env is not in the client bundle.
const getMobileDeepLink = createServerFn({ method: "GET" })
	.inputValidator((data: unknown) => MobileSearchSchema.parse(data))
	.handler(async ({ data }) => {
		const base = mobileCallbackBase(data.app);
		if (!base) return { kind: "refused" as const };
		const request = getRequest();
		const session = await auth.api.getSession({ headers: request.headers });
		if (!session) return { kind: "signed-out" as const };
		return {
			kind: "ok" as const,
			deepLink: buildMobileDeepLink(base, session.session.token, data.state),
		};
	});

export const Route = createFileRoute("/auth/mobile-callback")({
	head: () =>
		seo({
			title: "Returning to Lesefluss",
			isNoindex: true,
		}),
	validateSearch: (search: Record<string, unknown>): MobileSearch => ({
		...(typeof search.state === "string" ? { state: search.state } : {}),
		...(typeof search.app === "string" ? { app: search.app } : {}),
	}),
	beforeLoad: async ({ search }) => {
		const result = await getMobileDeepLink({ data: search });
		if (result.kind === "signed-out") {
			throw redirect({ to: "/login", search: { redirect: mobileCallbackPath(search) } });
		}
		return result;
	},
	loader: ({ context }) =>
		context.kind === "ok"
			? { kind: "ok" as const, deepLink: context.deepLink }
			: { kind: "refused" as const },
	component: MobileCallback,
});

function MobileCallback() {
	const data = Route.useLoaderData();
	const deepLink = data.kind === "ok" ? data.deepLink : undefined;

	React.useEffect(() => {
		if (deepLink) window.location.href = deepLink;
	}, [deepLink]);

	if (!deepLink) {
		return (
			<div className="flex min-h-[calc(100vh-8rem)] items-center justify-center px-6 py-16">
				<div className="w-full max-w-sm text-center">
					<h1 className="font-bold text-2xl tracking-tight">Sign-in could not continue</h1>
					<p className="mt-2 text-muted-foreground text-sm">
						This server does not sign in this build of the app.
					</p>
				</div>
			</div>
		);
	}

	return (
		<div className="flex min-h-[calc(100vh-8rem)] items-center justify-center px-6 py-16">
			<div className="w-full max-w-sm text-center">
				<h1 className="font-bold text-2xl tracking-tight">Returning to Lesefluss…</h1>
				<p className="mt-2 text-muted-foreground text-sm">
					If the app doesn't open automatically, tap the button below.
				</p>
				<Button asChild className="mt-6 w-full">
					<a href={deepLink}>Open Lesefluss</a>
				</Button>
			</div>
		</div>
	);
}
