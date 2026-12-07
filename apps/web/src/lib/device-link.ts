import { DEVICE_LINK_CLIENT_ID, isDeviceLinkCode, normalizeDeviceLinkCode } from "@lesefluss/core";
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { APIError } from "better-auth/api";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "~/db";
import { deviceCode } from "~/db/auth-schema";
import { auth } from "./auth";
import { checkLimit, getClientKey } from "./rate-limit";

export type DeviceLinkState =
	| "approved"
	| "denied"
	| "invalid"
	| "expired"
	| "already-used"
	| "signed-out"
	| "rate-limited";

export type DeviceLinkDecision = "approve" | "deny";

/** What the page shows about a pending code before the user decides. */
export type DeviceLinkRequest =
	| { state: "pending"; clientName: string; requestedAt: string }
	| { state: Exclude<DeviceLinkState, "approved" | "denied"> };

const CLIENT_NAMES: Record<string, string> = {
	[DEVICE_LINK_CLIENT_ID]: "the Lesefluss app",
};

const DecisionInput = z.object({
	code: z.string().min(1).max(200),
	decision: z.enum(["approve", "deny"]),
});

const DescribeInput = DecisionInput.pick({ code: true });

function apiErrorCode(err: unknown): string | null {
	if (!(err instanceof APIError)) throw err;
	const code = err.body?.error;
	return typeof code === "string" ? code : null;
}

// auth.api calls bypass better-auth's own limiter, so the page limits here.
function isRateLimited(request: Request): boolean {
	return !checkLimit(`device-link:${getClientKey(request)}`, { max: 30, windowMs: 60_000 }).ok;
}

// The plugin reports an unknown code and an already decided one alike; a
// status read tells them apart.
async function readDeviceLinkState(code: string, headers: Headers): Promise<DeviceLinkState> {
	try {
		const result = await auth.api.deviceVerify({ query: { user_code: code }, headers });
		return result.status === "pending" ? "invalid" : "already-used";
	} catch (err) {
		return apiErrorCode(err) === "expired_token" ? "expired" : "invalid";
	}
}

// Server-only so the client bundle drops them and the database import with them.
export const describeDeviceLinkRequest = createServerOnlyFn(async function describe(
	rawCode: string,
	headers: Headers,
): Promise<DeviceLinkRequest> {
	const code = normalizeDeviceLinkCode(rawCode);
	if (!isDeviceLinkCode(code)) return { state: "invalid" };
	const session = await auth.api.getSession({ headers });
	if (!session) return { state: "signed-out" };
	const [row] = await db
		.select({
			clientId: deviceCode.clientId,
			userId: deviceCode.userId,
			status: deviceCode.status,
			expiresAt: deviceCode.expiresAt,
			// created_at is the column default now() in the database connection's TimeZone,
			// stored without a zone; the plugin writes expires_at from a JS Date, in UTC.
			createdAtMs:
				sql<number>`extract(epoch from (${deviceCode.createdAt} at time zone current_setting('TimeZone'))) * 1000`.mapWith(
					Number,
				),
		})
		.from(deviceCode)
		.where(eq(deviceCode.userCode, code))
		.limit(1);
	if (!row) return { state: "invalid" };
	if (row.expiresAt < new Date()) return { state: "expired" };
	if (row.status !== "pending") return { state: "already-used" };
	if (row.userId && row.userId !== session.user.id) return { state: "already-used" };
	return {
		state: "pending",
		clientName: CLIENT_NAMES[row.clientId ?? ""] ?? "an unknown app",
		requestedAt: new Date(row.createdAtMs).toISOString(),
	};
});

export const decideDeviceLinkRequest = createServerOnlyFn(async function decide(
	rawCode: string,
	decision: DeviceLinkDecision,
	headers: Headers,
): Promise<DeviceLinkState> {
	const code = normalizeDeviceLinkCode(rawCode);
	if (!isDeviceLinkCode(code)) return "invalid";
	try {
		// The plugin refuses approve and deny for a code that no signed-in verify
		// claimed for this user; the verify is that claim.
		await auth.api.deviceVerify({ query: { user_code: code }, headers });
		if (decision === "approve") {
			await auth.api.deviceApprove({ body: { userCode: code }, headers });
			return "approved";
		}
		await auth.api.deviceDeny({ body: { userCode: code }, headers });
		return "denied";
	} catch (err) {
		switch (apiErrorCode(err)) {
			case "unauthorized":
				return "signed-out";
			case "expired_token":
				return "expired";
			case "access_denied":
				return "already-used";
			case "invalid_request":
				return readDeviceLinkState(code, headers);
			default:
				return "invalid";
		}
	}
});

export const describeDeviceLink = createServerFn({ method: "POST" })
	.inputValidator((data: unknown) => DescribeInput.parse(data))
	.handler(async ({ data }): Promise<DeviceLinkRequest> => {
		const request = getRequest();
		if (isRateLimited(request)) return { state: "rate-limited" };
		return describeDeviceLinkRequest(data.code, request.headers);
	});

export const decideDeviceLink = createServerFn({ method: "POST" })
	.inputValidator((data: unknown) => DecisionInput.parse(data))
	.handler(async ({ data }): Promise<DeviceLinkState> => {
		const request = getRequest();
		if (isRateLimited(request)) return "rate-limited";
		return decideDeviceLinkRequest(data.code, data.decision, request.headers);
	});
