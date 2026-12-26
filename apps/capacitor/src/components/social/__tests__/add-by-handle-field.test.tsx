import type { AddFriendByHandleResult } from "@lesefluss/core";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AuthedFetchError } from "../../../services/authed-fetch";
import { click, type Rendered, render } from "../../../test/render";

const authedFetch = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();
vi.mock("../../../services/authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../services/authed-fetch")>()),
	authedFetch: (path: string, init?: RequestInit) => authedFetch(path, init),
}));
const offerPushAfterFriendship = vi.fn();
const toastSuccess = vi.fn();
vi.mock("../../toast", () => ({ toast: { success: (msg: string) => toastSuccess(msg) } }));
vi.mock("../../../services/push/offer", () => ({
	offerPushAfterFriendship: () => offerPushAfterFriendship(),
}));

const { AddByHandleField } = await import("../add-by-handle-field");

const bea = { userId: "u-bea", handle: "bea", name: "Bea", avatarUrl: null };

function answer(result: AddFriendByHandleResult) {
	authedFetch.mockResolvedValueOnce(Response.json(result));
}
function reject(status: number, reason: string) {
	authedFetch.mockRejectedValueOnce(new AuthedFetchError(status, "", { error: reason, reason }));
}

const sentHandle = () => JSON.parse(String(authedFetch.mock.calls.at(-1)?.[1]?.body)).handle;

let view: Rendered;
beforeEach(async () => {
	authedFetch.mockReset();
	view = await render(<AddByHandleField />);
});
afterEach(() => view.unmount());

const field = () => {
	const input = view.container.querySelector<HTMLInputElement>(
		'input[aria-label="Friend\'s handle"]',
	);
	if (!input) throw new Error("no handle field");
	return input;
};

async function send(typed: string) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field(), typed);
		field().dispatchEvent(new Event("input", { bubbles: true }));
	});
	await click(view.getButton("Add"));
}

describe("AddByHandleField", () => {
	test("sends the typed handle without its @ and says who got the request", async () => {
		answer({ outcome: "sent", person: bea });
		await send("  @Bea ");
		expect(sentHandle()).toBe("Bea");
		expect(view.text()).toContain("Friend request sent to Bea (@bea).");
		expect(field().value).toBe("");
	});

	test("a typed @ is not shown twice, and an error marks the field (LESE-420)", async () => {
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
				field(),
				"@bea",
			);
			field().dispatchEvent(new Event("input", { bubbles: true }));
		});
		expect(field().value).toBe("bea");
		reject(404, "not_found");
		await click(view.getButton("Add"));
		const status = view.container.querySelector('[role="status"]');
		expect(field().getAttribute("aria-invalid")).toBe("true");
		expect(field().getAttribute("aria-describedby")).toBe(status?.id);
		expect(status?.textContent).toBe("No one with that handle.");
	});

	test("an unknown handle and one the server finds invalid read the same", async () => {
		reject(404, "not_found");
		await send("ghost");
		const unknown = view.text();
		expect(unknown).toContain("No one with that handle.");

		reject(400, "invalid");
		await send("ghost");
		expect(view.text()).toBe(unknown);
	});

	test("a malformed handle shows the handle format at the field and sends nothing", async () => {
		await send("a b");
		expect(view.text()).toContain("3 to 20 letters, digits or underscores.");
		expect(authedFetch).not.toHaveBeenCalled();
	});

	test("asking back someone who had asked says you are now friends", async () => {
		answer({ outcome: "now_friends", person: bea });
		await send("bea");
		expect(toastSuccess).toHaveBeenCalledWith("Bea (@bea) had asked you too. You're now friends.");
		expect(offerPushAfterFriendship).toHaveBeenCalled();
	});

	test("own handle, a friend and a pending request each have their own text", async () => {
		answer({ outcome: "own_handle" });
		await send("my_own");
		expect(view.text()).toContain("That's your own handle.");

		answer({ outcome: "already_friends", person: bea });
		await send("bea");
		expect(view.text()).toContain("You're already friends with Bea (@bea).");

		answer({ outcome: "already_pending", person: bea });
		await send("bea");
		expect(view.text()).toContain("You already sent Bea (@bea) a request.");
	});

	test("past the rate limit it shows the usual rate-limit text", async () => {
		reject(429, "rate_limited");
		await send("bea");
		expect(view.text()).toContain("Too many requests. Try again later.");
	});

	test("sends nothing for an empty field or a lone @", async () => {
		await send(" @ ");
		expect(view.getButton("Add").disabled).toBe(true);
		expect(authedFetch).not.toHaveBeenCalled();
	});
});
