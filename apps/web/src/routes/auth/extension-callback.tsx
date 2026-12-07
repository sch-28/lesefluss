import { Button } from "@lesefluss/ui/button";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import * as React from "react";
import {
	type ExtensionSearch,
	ExtensionSearchSchema,
	extensionCallbackFor,
} from "~/lib/extension-handoff";
import { seo } from "~/utils/seo";

const getExtensionCallback = createServerFn({ method: "GET" })
	.inputValidator((data: unknown) => ExtensionSearchSchema.parse(data))
	.handler(async ({ data }) => {
		setResponseHeader("Cache-Control", "no-store");
		return extensionCallbackFor(data, getRequest().headers);
	});

function buildRouteSearch({ redirectUri, state, challenge }: ExtensionSearch): string {
	const params = new URLSearchParams({ redirect_uri: redirectUri ?? "" });
	if (state) params.set("state", state);
	if (challenge) params.set("challenge", challenge);
	return `/auth/extension-callback?${params.toString()}`;
}

export const Route = createFileRoute("/auth/extension-callback")({
	head: () =>
		seo({
			title: "Returning to Lesefluss Extension",
			isNoindex: true,
		}),
	headers: () => ({ "Cache-Control": "no-store" }),
	validateSearch: (search: Record<string, unknown>): ExtensionSearch => ({
		redirectUri: typeof search.redirect_uri === "string" ? search.redirect_uri : null,
		...(typeof search.state === "string" ? { state: search.state } : {}),
		...(typeof search.challenge === "string" ? { challenge: search.challenge } : {}),
	}),
	beforeLoad: async ({ search }) => {
		const result = await getExtensionCallback({ data: search });
		if (result.kind === "signed-out") {
			throw redirect({ to: "/login", search: { redirect: buildRouteSearch(search) } });
		}
		return result;
	},
	loader: ({ context }) =>
		context.kind === "ok"
			? { kind: "ok" as const, callbackUrl: context.callbackUrl }
			: { kind: "error" as const },
	component: ExtensionCallback,
});

function ExtensionCallback() {
	const data = Route.useLoaderData();
	const callbackUrl = data.kind === "ok" ? data.callbackUrl : undefined;

	React.useEffect(() => {
		if (callbackUrl) window.location.href = callbackUrl;
	}, [callbackUrl]);

	if (data.kind === "error") {
		return (
			<div className="flex min-h-[calc(100vh-8rem)] items-center justify-center px-6 py-16">
				<div className="w-full max-w-sm text-center">
					<h1 className="font-bold text-2xl tracking-tight">Sign-in could not continue</h1>
					<p className="mt-2 text-muted-foreground text-sm">
						The extension's redirect URI was not recognised by this server. Make sure the
						extension's published ID is on the allowlist.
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
					If the extension doesn't continue automatically, tap the button below.
				</p>
				<Button asChild className="mt-6 w-full">
					<a href={callbackUrl}>Continue sign-in</a>
				</Button>
			</div>
		</div>
	);
}
