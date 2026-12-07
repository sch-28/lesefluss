// @vitest-environment node
import { randomUUID } from "node:crypto";
import { describe, expect, test } from "vitest";
import { authRateRules, unaddressedSignInRefusal } from "./auth-rate-rules";
import { CLIENT_ADDRESS_HEADER } from "./client-address";

const addressed = new Request("http://app/", { headers: { [CLIENT_ADDRESS_HEADER]: "1.2.3.4" } });
const unaddressed = new Request("http://app/");
const signInDefault = { window: 10, max: 3 };
const email = () => `${randomUUID()}@example.com`;

describe("authRateRules", () => {
	const rules = authRateRules({ "/device/code": { window: 60, max: 5 } });

	test("keeps the configured rule for an addressed client", () => {
		expect(rules["/device/code"]?.(addressed, signInDefault)).toEqual({ window: 60, max: 5 });
	});

	test("the catch-all and sign-in keep better-auth's own rule for an addressed client", () => {
		expect(rules["/**"]?.(addressed, signInDefault)).toEqual(signInDefault);
		expect(rules["/sign-in/email"]?.(addressed, signInDefault)).toEqual(signInDefault);
	});

	test("widens the shared bucket without a trusted address, but keeps it finite", () => {
		expect(rules["/**"]?.(unaddressed, signInDefault)).toEqual({ window: 10, max: 60 });
		expect(rules["/device/code"]?.(unaddressed, signInDefault)).toEqual({ window: 60, max: 100 });
	});

	test("unaddressed sign-in skips the shared bucket", () => {
		expect(rules["/sign-in/email"]?.(unaddressed, signInDefault)).toBe(false);
	});

	test("exact paths are matched before the catch-all", () => {
		expect(Object.keys(rules)).toEqual(["/device/code", "/sign-in/email", "/**"]);
	});
});

describe("unaddressedSignInRefusal", () => {
	test("never limits an addressed sign-in", () => {
		const victim = email();
		for (let i = 0; i < 20; i++) {
			expect(unaddressedSignInRefusal(addressed.headers, victim)).toBeNull();
		}
	});

	test("limits unaddressed sign-ins per account, case-insensitively, and leaves others alone", () => {
		const victim = email();
		for (let i = 0; i < 10; i++) {
			expect(unaddressedSignInRefusal(unaddressed.headers, victim)).toBeNull();
		}
		expect(
			unaddressedSignInRefusal(unaddressed.headers, ` ${victim.toUpperCase()} `),
		).toBeGreaterThan(0);
		expect(unaddressedSignInRefusal(unaddressed.headers, email())).toBeNull();
	});

	test("hammering one account does not use up the global ceiling", () => {
		const victim = email();
		for (let i = 0; i < 400; i++) unaddressedSignInRefusal(unaddressed.headers, victim);
		expect(unaddressedSignInRefusal(unaddressed.headers, email())).toBeNull();
	});

	test("leaves requests without an email to better-auth's validation", () => {
		expect(unaddressedSignInRefusal(undefined, undefined)).toBeNull();
	});

	test("an overlong email gets no account bucket", () => {
		const overlong = `${"a".repeat(250)}@example.com`;
		for (let i = 0; i < 12; i++) {
			expect(unaddressedSignInRefusal(unaddressed.headers, overlong)).toBeNull();
		}
	});

	// Last in the file: it spends the shared ceiling for the rest of the window.
	test("caps unaddressed sign-ins across all accounts", () => {
		let refused = 0;
		for (let i = 0; i < 400; i++) {
			if (unaddressedSignInRefusal(unaddressed.headers, email()) !== null) refused++;
		}
		expect(refused).toBeGreaterThan(0);
		expect(400 - refused).toBeLessThanOrEqual(300);
	});
});
