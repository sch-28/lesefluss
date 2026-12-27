import { describe, expect, it } from "vitest";
import { AuthedFetchError } from "../../authed-fetch";
import { highlightShareErrorMessage } from "../profile-highlights";

const refused = (status: number, reason?: string) =>
	new AuthedFetchError(status, "", reason ? { error: "refused", reason } : null);

describe("highlightShareErrorMessage", () => {
	it("explains each refusal the server can give", () => {
		expect(highlightShareErrorMessage(refused(400, "too_long"))).toContain("300");
		expect(highlightShareErrorMessage(refused(409, "book_limit"))).toContain("20");
		expect(highlightShareErrorMessage(refused(409, "highlight_not_synced"))).not.toBe(
			highlightShareErrorMessage(refused(409, "book_limit")),
		);
		expect(highlightShareErrorMessage(refused(403, "suspended"))).toMatch(/suspend/i);
		expect(highlightShareErrorMessage(refused(409, "highlight_removed"))).toMatch(
			/removed after a report/,
		);
		expect(highlightShareErrorMessage(refused(429))).toMatch(/try again|too many|later/i);
	});

	it("names a dropped connection", () => {
		expect(highlightShareErrorMessage(new TypeError("Failed to fetch"))).toBeTruthy();
	});
});
