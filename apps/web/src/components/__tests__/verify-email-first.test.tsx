import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Route } from "~/routes/login/index";
import { socialErrorUrl, VerifyEmailFirst } from "../verify-email-first";

const validateSearch = Route.options.validateSearch as (search: Record<string, unknown>) => {
	redirect?: string;
	error?: string;
};

describe("verify your email first", () => {
	it("sends a failed social sign-in back to the login page, keeping the redirect", () => {
		expect(socialErrorUrl(undefined)).toBe("/login");
		const url = new URL(socialErrorUrl("/invite/abc?x=1"), "https://lesefluss.test");
		expect(url.pathname).toBe("/login");
		expect(url.searchParams.get("redirect")).toBe("/invite/abc?x=1");
	});

	it("takes no text from the address: the not-linked code, else a generic failure", () => {
		expect(validateSearch({ error: "account_not_linked" }).error).toBe("account_not_linked");
		for (const error of ["state_mismatch", "<b>hi</b>"]) {
			expect(validateSearch({ error }).error, error).toBe("social_failed");
		}
		for (const error of [1, "", undefined]) {
			expect(validateSearch({ error }), String(error)).toHaveProperty("error", undefined);
		}
	});

	it("tells the user to verify the password account's email before using Google or Discord", () => {
		document.body.innerHTML = renderToString(<VerifyEmailFirst onDismiss={() => {}} />);
		const panel = document.querySelector("[data-testid=verify-email-first]");
		expect(panel?.getAttribute("role")).toBe("alert");
		expect(panel?.querySelector("h2")?.textContent).toBe("Verify your email first");
		expect(panel?.textContent).toContain("Sign in with your password");
	});
});
