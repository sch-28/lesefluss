import type { PairCredentials } from "@lesefluss/core/pairing";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Connection } from "@/services/connectors/connections";
import { click, type Rendered, render } from "@/test/render";
import { OWN_KEY_FIELD_ERROR, type ShareDraft, ShareSetup, sharePlan } from "../share-setup";

const connection = (id: string, over: Partial<Connection> = {}): Connection => ({
	id,
	kind: "s3",
	label: `Shelf ${id}`,
	displayHost: "s3.example.com",
	plainHttp: false,
	deleted: false,
	createdAt: 1,
	updatedAt: 1,
	sharedBy: null,
	sharedByConnectorId: null,
	sharedByName: null,
	connectedHere: true,
	keysRemembered: false,
	...over,
});

const OWN = connection("a1");
const RECEIVED = connection("b2", {
	sharedBy: "user-jan",
	sharedByConnectorId: "a1b2c3d4e5f60001",
	sharedByName: "Jan",
});

async function type(field: HTMLInputElement, value: string) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

const inputLabelled = (view: Rendered, label: string) => {
	const labelEl = [...view.container.querySelectorAll("label")].find(
		(l) => l.textContent === label,
	);
	const input =
		labelEl && view.container.querySelector<HTMLInputElement>(`#${CSS.escape(labelEl.htmlFor)}`);
	if (!input) throw new Error(`No input labelled ${label}`);
	return input;
};

const otherKey: ShareDraft = { chosen: [OWN.id], key: "other", typed: {} };

describe("ShareSetup (LESE-368)", () => {
	it("offers a received connection only as the sharer's to share", async () => {
		const view = await render(
			<ShareSetup
				connections={[OWN, RECEIVED]}
				initial={{ chosen: [OWN.id], key: "own", typed: {} }}
				submitLabel="Show code"
				onSubmit={vi.fn()}
			/>,
		);
		expect(view.text()).toContain("Shared by Jan · only they can share it");
		expect(view.container.querySelectorAll('[role="switch"]')).toHaveLength(1);
	});

	it("shows the warning for the chosen key before the code", async () => {
		const view = await render(
			<ShareSetup
				connections={[OWN]}
				initial={{ chosen: [OWN.id], key: "own", typed: {} }}
				submitLabel="Show code"
				onSubmit={vi.fn()}
			/>,
		);
		const note = () => view.container.querySelector('[role="note"]')?.textContent ?? "";
		expect(note()).toContain("That also signs out your own devices");
		const other = view.container.querySelector<HTMLElement>('[role="radio"][value="other"]');
		if (!other) throw new Error("no different-key option");
		await click(other);
		expect(note()).toContain("Make it read-only at your provider");
		expect(note()).not.toContain("signs out your own devices");
	});

	it("marks an empty different key at its fields and does not go on", async () => {
		const onSubmit = vi.fn();
		const view = await render(
			<ShareSetup
				connections={[OWN]}
				initial={otherKey}
				submitLabel="Show code"
				onSubmit={onSubmit}
			/>,
		);
		await click(view.getButton("Show code"));
		expect(onSubmit).not.toHaveBeenCalled();
		expect(inputLabelled(view, "Access key ID").getAttribute("aria-invalid")).toBe("true");
		expect(inputLabelled(view, "Secret access key").type).toBe("password");
		expect(view.text()).toContain("Enter the secret access key");
	});

	it("hides Test where the engine cannot test a typed key", async () => {
		const view = await render(
			<ShareSetup
				connections={[OWN]}
				initial={otherKey}
				submitLabel="Show code"
				onSubmit={vi.fn()}
			/>,
		);
		expect(view.queryButton("Test")).toBeNull();
	});

	it("tests a typed key and marks the fields when the sign-in is wrong", async () => {
		const testWith = vi.fn(async () => ({
			ok: false as const,
			part: "credentials" as const,
			detail: "Key not accepted",
		}));
		const view = await render(
			<ShareSetup
				connections={[OWN]}
				initial={otherKey}
				submitLabel="Show code"
				testWith={testWith}
				onSubmit={vi.fn()}
			/>,
		);
		await type(inputLabelled(view, "Access key ID"), " AKIAFORMIA ");
		await type(inputLabelled(view, "Secret access key"), "secret");
		await click(view.getButton("Test"));
		expect(testWith).toHaveBeenCalledWith(OWN.id, {
			accessKeyId: "AKIAFORMIA",
			secretAccessKey: "secret",
		});
		expect(inputLabelled(view, "Access key ID").getAttribute("aria-invalid")).toBe("true");
		expect(view.text()).toContain("Key not accepted");
	});

	it("says to wait when the desktop's key tests for the minute are used up (LESE-395)", async () => {
		const testWith = vi.fn(async () => {
			throw new Error("Error invoking remote method 'pair:call': Error: E_KEY_TEST_LIMIT");
		});
		const view = await render(
			<ShareSetup
				connections={[OWN]}
				initial={otherKey}
				submitLabel="Show code"
				testWith={testWith}
				onSubmit={vi.fn()}
			/>,
		);
		await type(inputLabelled(view, "Access key ID"), "AKIAFORMIA");
		await type(inputLabelled(view, "Secret access key"), "secret");
		await click(view.getButton("Test"));
		expect(view.text()).toContain("Test: Too many tries. Wait a moment, then test again.");
		expect(view.text()).not.toContain("Could not test the key");
	});

	it("shows an own-key refusal at the field it came from", async () => {
		const view = await render(
			<ShareSetup
				connections={[OWN]}
				initial={{ ...otherKey, typed: { [OWN.id]: { first: "AKIA", second: "mine" } } }}
				ownKeyAt={[OWN.id]}
				submitLabel="Send"
				onSubmit={vi.fn()}
			/>,
		);
		expect(view.text()).toContain(OWN_KEY_FIELD_ERROR);
		expect(inputLabelled(view, "Access key ID").getAttribute("aria-invalid")).toBe("true");
	});

	it("refuses a typed own key at Show code and at Test, before any code (LESE-377)", async () => {
		const onSubmit = vi.fn();
		const testWith = vi.fn();
		const checkOwnKey = vi.fn(
			async (_id: string, c: PairCredentials) => "accessKeyId" in c && c.accessKeyId === "MINE",
		);
		const view = await render(
			<ShareSetup
				connections={[OWN]}
				initial={{ ...otherKey, typed: { [OWN.id]: { first: "MINE", second: "secret" } } }}
				submitLabel="Show code"
				testWith={testWith}
				checkOwnKey={checkOwnKey}
				onSubmit={onSubmit}
			/>,
		);
		await click(view.getButton("Show code"));
		expect(checkOwnKey).toHaveBeenCalledWith(OWN.id, {
			accessKeyId: "MINE",
			secretAccessKey: "secret",
		});
		expect(onSubmit).not.toHaveBeenCalled();
		expect(view.text()).toContain(OWN_KEY_FIELD_ERROR);
		expect(inputLabelled(view, "Access key ID").getAttribute("aria-invalid")).toBe("true");

		await click(view.getButton("Test"));
		expect(testWith).not.toHaveBeenCalled();
		expect(view.text()).toContain(OWN_KEY_FIELD_ERROR);

		await type(inputLabelled(view, "Access key ID"), "OTHER");
		await click(view.getButton("Show code"));
		expect(onSubmit).toHaveBeenCalledTimes(1);
	});

	it("refuses an own key at Test alone, without testing it, and the Test button is free again (LESE-378)", async () => {
		const testWith = vi.fn();
		const checkOwnKey = vi.fn(async () => true);
		const view = await render(
			<ShareSetup
				connections={[OWN]}
				initial={{ ...otherKey, typed: { [OWN.id]: { first: "MINE", second: "secret" } } }}
				submitLabel="Show code"
				testWith={testWith}
				checkOwnKey={checkOwnKey}
				onSubmit={vi.fn()}
			/>,
		);
		await click(view.getButton("Test"));
		expect(checkOwnKey).toHaveBeenCalledTimes(1);
		expect(testWith).not.toHaveBeenCalled();
		expect(view.text()).toContain("That is your own key");
		expect(inputLabelled(view, "Access key ID").getAttribute("aria-invalid")).toBe("true");
		expect(view.getButton("Test").disabled).toBe(false);
		expect(view.container.querySelector(".animate-spin")).toBeNull();
	});

	it("goes on when the check cannot answer, leaving the own key to the engine (LESE-377)", async () => {
		const onSubmit = vi.fn();
		const view = await render(
			<ShareSetup
				connections={[OWN]}
				initial={{ ...otherKey, typed: { [OWN.id]: { first: "MINE", second: "secret" } } }}
				submitLabel="Show code"
				checkOwnKey={vi.fn(async () => {
					throw new Error("refused");
				})}
				onSubmit={onSubmit}
			/>,
		);
		await click(view.getButton("Show code"));
		expect(onSubmit).toHaveBeenCalledTimes(1);
	});

	it("marks every connection whose typed key was refused as the own one", async () => {
		const SECOND = connection("c3");
		const THIRD = connection("d4");
		const view = await render(
			<ShareSetup
				connections={[OWN, SECOND, THIRD]}
				initial={{ ...otherKey, chosen: [OWN.id, SECOND.id, THIRD.id] }}
				ownKeyAt={[OWN.id, THIRD.id]}
				submitLabel="Send"
				onSubmit={vi.fn()}
			/>,
		);
		const keyFields = [...view.container.querySelectorAll("input")].filter((input) =>
			[...view.container.querySelectorAll("label")].some(
				(l) => l.textContent === "Access key ID" && l.htmlFor === input.id,
			),
		);
		expect(keyFields.map((f) => f.getAttribute("aria-invalid"))).toEqual(["true", null, "true"]);
		expect(view.text().split(OWN_KEY_FIELD_ERROR)).toHaveLength(3);
	});

	it("sends no key with Share your key, and the typed one per connection otherwise", () => {
		const opds = connection("c3", { kind: "opds" });
		const draft: ShareDraft = {
			chosen: [OWN.id, opds.id, RECEIVED.id],
			key: "other",
			typed: {
				[OWN.id]: { first: "AKIA", second: "s" },
				[opds.id]: { first: "mia", second: "" },
			},
		};
		expect(sharePlan(draft, [OWN, opds, RECEIVED])).toEqual({
			items: [
				{ id: OWN.id, label: OWN.label },
				{ id: opds.id, label: opds.label },
			],
			credentials: {
				[OWN.id]: { accessKeyId: "AKIA", secretAccessKey: "s" },
				[opds.id]: { username: "mia", password: "" },
			},
		});
		expect(sharePlan({ ...draft, key: "own" }, [OWN, opds, RECEIVED]).credentials).toBeUndefined();
	});
});
