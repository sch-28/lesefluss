import { BusyLabel } from "@lesefluss/ui/busy-label";
import { Button } from "@lesefluss/ui/button";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest, setCookie, setResponseHeader } from "@tanstack/react-start/server";
import * as React from "react";
import { HandoverCode, useStillHere } from "~/components/handover-code";
import { HANDOFF_CODE_LENGTH, handoverCodeFor, mobileCallbackPath } from "~/lib/mobile-callback";
import {
	MOBILE_FLOW_COOKIE,
	type MobileSearch,
	MobileSearchSchema,
	mobileDeepLinkFor,
	mobileFlowMark,
} from "~/lib/mobile-deep-link";
import { seo } from "~/utils/seo";

// The app check runs here, not in beforeLoad: its server env is not in the client bundle.
const getMobileDeepLink = createServerFn({ method: "GET" })
	.inputValidator((data: unknown) => MobileSearchSchema.parse(data))
	.handler(async ({ data }) => {
		setResponseHeader("Cache-Control", "no-store");
		const { headers } = getRequest();
		if (data.state && headers.get("sec-fetch-site") === "none") {
			setCookie(MOBILE_FLOW_COOKIE, mobileFlowMark(data), {
				httpOnly: true,
				secure: true,
				sameSite: "lax",
				path: "/",
				maxAge: 10 * 60,
			});
		}
		return mobileDeepLinkFor(data, headers);
	});

// POST: the server-fn CSRF check admits only our own page, so this is the user's tap.
const confirmMobileHandoff = createServerFn({ method: "POST" })
	.inputValidator((data: unknown) => MobileSearchSchema.parse(data))
	.handler(async ({ data }) => {
		setResponseHeader("Cache-Control", "no-store");
		return mobileDeepLinkFor(data, getRequest().headers, { confirmed: true });
	});

export const Route = createFileRoute("/auth/mobile-callback")({
	head: () =>
		seo({
			title: "Returning to Lesefluss",
			isNoindex: true,
		}),
	headers: () => ({ "Cache-Control": "no-store" }),
	validateSearch: (search: Record<string, unknown>): MobileSearch => ({
		...(typeof search.state === "string" ? { state: search.state } : {}),
		...(typeof search.challenge === "string" ? { challenge: search.challenge } : {}),
		...(typeof search.app === "string" ? { app: search.app } : {}),
	}),
	beforeLoad: async ({ search }) => {
		const result = await getMobileDeepLink({ data: search });
		if (result.kind === "signed-out") {
			throw redirect({ to: "/login", search: { redirect: mobileCallbackPath(search) } });
		}
		return result;
	},
	loader: ({ context }) => {
		if (context.kind === "ok") {
			return {
				kind: "ok" as const,
				deepLink: context.deepLink,
				handoverCode: context.handoverCode,
			};
		}
		if (context.kind === "confirm") return { kind: "confirm" as const, email: context.email };
		return {
			kind: "refused" as const,
			reason: context.kind === "refused" ? context.reason : "request",
		};
	},
	component: MobileCallback,
});

const RESTART_COPY = "Start the sign-in again from the Lesefluss app.";

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<div className="flex min-h-[calc(100vh-8rem)] items-center justify-center px-6 py-16">
			<div className="w-full max-w-sm text-center">
				<h1 className="font-bold text-2xl tracking-tight">{title}</h1>
				{children}
			</div>
		</div>
	);
}

/**
 * The desktop app has no App Link, so whether its scheme opened it is unknown: the
 * code shows at once. A phone gets it only while the page stays in front.
 */
function CodeIfAppMissed({ code }: { code: string | undefined }) {
	const isDesktop = Route.useSearch().app === "desktop";
	const isStillHere = useStillHere();
	if (!code) return null;
	return <HandoverCode code={code} isPhone={!isDesktop} isShown={isDesktop || isStillHere} />;
}

const reservedCodeFor = (state: string | undefined) =>
	state ? handoverCodeFor({ code: "0".repeat(HANDOFF_CODE_LENGTH) }, state) : undefined;

function OpenHint() {
	const isDesktop = Route.useSearch().app === "desktop";
	return (
		<p className="mt-2 text-muted-foreground text-sm">
			{isDesktop
				? "If the app doesn't open on its own, click the button below."
				: "If the app doesn't open automatically, tap the button below."}
		</p>
	);
}

function MobileCallback() {
	const data = Route.useLoaderData();
	const deepLink = data.kind === "ok" ? data.deepLink : undefined;

	React.useEffect(() => {
		if (deepLink) window.location.href = deepLink;
	}, [deepLink]);

	if (data.kind === "confirm") return <ConfirmHandoff email={data.email} />;

	if (data.kind === "refused") {
		return (
			<Shell title="Sign-in could not continue">
				<p className="mt-2 text-muted-foreground text-sm">
					{data.reason === "app"
						? "This server does not sign in this build of the app."
						: RESTART_COPY}
				</p>
			</Shell>
		);
	}

	return (
		<Shell title="Returning to Lesefluss…">
			<OpenHint />
			<Button asChild className="mt-6 w-full">
				<a href={deepLink}>Open Lesefluss</a>
			</Button>
			<CodeIfAppMissed code={data.kind === "ok" ? data.handoverCode : undefined} />
		</Shell>
	);
}

/** The confirm step holds the code block's place, so neither Open Lesefluss nor a failure moves Continue. */
function ReservedCode({ state }: { state: string | undefined }) {
	const code = reservedCodeFor(state);
	return code ? <HandoverCode code={code} isPhone isShown={false} /> : null;
}

function ConfirmHandoff({ email }: { email: string }) {
	const search = Route.useSearch();
	const [failed, setFailed] = React.useState(false);
	const [pending, setPending] = React.useState(false);
	const [deepLink, setDeepLink] = React.useState<string>();
	const [handoverCode, setHandoverCode] = React.useState<string>();

	const handOver = async () => {
		setPending(true);
		setFailed(false);
		const result = await confirmMobileHandoff({ data: search }).catch(() => null);
		if (result?.kind === "ok") {
			setDeepLink(result.deepLink);
			setHandoverCode(result.handoverCode);
			window.location.href = result.deepLink;
			return;
		}
		setPending(false);
		setFailed(true);
	};

	return (
		<Shell title="Sign in to the Lesefluss app?">
			<p className="mt-2 text-muted-foreground text-sm">
				The app will be signed in as <span className="font-medium text-foreground">{email}</span>.
				Continue only if you started this sign-in from the Lesefluss app.
			</p>
			{deepLink ? (
				<>
					<Button asChild className="mt-6 w-full">
						<a href={deepLink}>Open Lesefluss</a>
					</Button>
					<CodeIfAppMissed code={handoverCode} />
				</>
			) : (
				<>
					<Button className="mt-6 w-full" disabled={pending} onClick={handOver}>
						<BusyLabel isBusy={pending} label="Continue to the app" busyLabel="Signing in…" />
					</Button>
					<div className="grid *:[grid-area:1/1]">
						<ReservedCode state={search.state} />
						{failed && <p className="mt-3 text-destructive text-sm">{RESTART_COPY}</p>}
					</div>
				</>
			)}
		</Shell>
	);
}
