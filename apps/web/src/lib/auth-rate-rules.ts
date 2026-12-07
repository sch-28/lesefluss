import { hasClientAddress } from "./client-address";
import { checkLimit, limitReached } from "./rate-limit";

interface Rule {
	window: number;
	max: number;
}
type RuleFn = (request: Request, current: Rule) => Rule | false;

export const SIGN_IN_PATH = "/sign-in/email";

/**
 * Without a trusted address better-auth counts every client in one bucket per
 * path. Other paths get that bucket widened but finite. Sign-in skips it, so
 * one client cannot hold it shut for everyone, and is limited per account and
 * by a global ceiling in unaddressedSignInRefusal instead.
 */
export const UNADDRESSED_SCALE = 20;

function addressed(rule?: Rule, skipUnaddressed = false): RuleFn {
	return (request, current) => {
		const base = rule ?? current;
		if (hasClientAddress(request.headers)) return base;
		if (skipUnaddressed) return false;
		return { window: base.window, max: base.max * UNADDRESSED_SCALE };
	};
}

// Exact paths come before the catch-all: better-auth takes the first key that matches.
export function authRateRules(rules: Record<string, Rule>): Record<string, RuleFn> {
	return {
		...Object.fromEntries(Object.entries(rules).map(([path, rule]) => [path, addressed(rule)])),
		[SIGN_IN_PATH]: addressed(undefined, true),
		"/**": addressed(),
	};
}

export const UNADDRESSED_SIGN_IN_ACCOUNT_LIMIT = { max: 10, windowMs: 15 * 60_000 };
export const UNADDRESSED_SIGN_IN_CEILING = { max: 300, windowMs: 60_000 };
const MAX_EMAIL_LENGTH = 254;

/** Retry-after seconds when an unaddressed sign-in is over its account or global limit, else null. */
export function unaddressedSignInRefusal(
	headers: Headers | undefined,
	email: unknown,
): number | null {
	if (hasClientAddress(headers) || typeof email !== "string") return null;
	// Longer than any valid address, so no key of unbounded size is stored for it.
	const accountKey =
		email.length > MAX_EMAIL_LENGTH ? null : `sign-in-account:${email.trim().toLowerCase()}`;
	// An account already over its limit is refused without spending the shared
	// ceiling, and a request the ceiling refuses never creates an account bucket.
	const locked = accountKey && limitReached(accountKey, UNADDRESSED_SIGN_IN_ACCOUNT_LIMIT);
	if (locked) return locked;
	const global = checkLimit("sign-in-unaddressed", UNADDRESSED_SIGN_IN_CEILING);
	if (!global.ok) return global.retryAfter ?? 1;
	if (!accountKey) return null;
	const account = checkLimit(accountKey, UNADDRESSED_SIGN_IN_ACCOUNT_LIMIT);
	return account.ok ? null : (account.retryAfter ?? 1);
}
