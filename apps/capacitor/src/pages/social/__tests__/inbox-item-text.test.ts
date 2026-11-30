import type { InboxItem } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { inboxItemText } from "../inbox";

const received = (state: "pending" | "accepted", readTogether?: true): InboxItem => ({
	id: "n1",
	type: "collection_share_received",
	createdAt: 0,
	readAt: null,
	actor: null,
	payload: null,
	subject: {
		kind: "collection_share",
		shareId: "s1",
		state,
		name: "City Watch",
		entryCount: 3,
		...(readTogether ? { readTogether } : {}),
	},
});

describe("a shared list in the inbox", () => {
	it("names the ask to read it together", () => {
		expect(inboxItemText(received("pending", true))).toBe(
			"shared a list of books with you and asks to read it together.",
		);
		expect(inboxItemText(received("accepted", true))).toBe(
			"shared a list of books with you and asks to read it together. It's in your library.",
		);
	});

	it("says nothing of reading together without an ask", () => {
		expect(inboxItemText(received("pending"))).toBe("shared a list of books with you.");
	});
});
