import { type PairCode, parsePairInput } from "@lesefluss/core/pairing";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Connection } from "@/services/connectors/connections";
import type { DesktopPairing } from "@/services/desktop";
import {
	engineWith,
	ID,
	JAN,
	MIA,
	relay,
	s3,
	until,
} from "@/services/pairing/__tests__/pair-relay";
import { PairSession } from "@/services/pairing/session";
import { click, type Rendered, render } from "@/test/render";

const world = vi.hoisted(() => ({
	engine: null as DesktopPairing | null,
	transport: null as unknown,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useNavigate: () => vi.fn(),
}));
vi.mock("@/contexts/sync-context-value", () => ({
	useSyncContext: () => ({ isLoggedIn: true, isSessionResolved: true }),
}));
vi.mock("@/services/social/profile", () => ({ ownUserId: async () => JAN.userId }));
vi.mock("@/services/pairing", async (importOriginal) => ({
	...(await importOriginal<object>()),
	getPairEngine: () => world.engine,
	get serverPairTransport() {
		return world.transport;
	},
}));

const { PairDialog } = await import("../pair-dialog");

const SHELF: Connection = {
	id: ID,
	kind: "s3",
	label: "Shelf",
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
};

/** Bounded by time, not ticks: sealing runs real crypto, which a loaded full run slows down. */
async function waitFor(view: Rendered, check: () => boolean, what: string, timeoutMs = 4_000) {
	const deadline = Date.now() + timeoutMs;
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`never saw ${what}, at: ${view.text()}`);
		await act(async () => {
			await new Promise((r) => setTimeout(r, 5));
		});
	}
}

async function type(field: HTMLInputElement, value: string) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

const inputLabelled = (view: Rendered, label: string) => {
	const labelEl = [...document.querySelectorAll("label")].find((l) => l.textContent === label);
	const input =
		labelEl && document.querySelector<HTMLInputElement>(`#${CSS.escape(labelEl.htmlFor)}`);
	if (!input) throw new Error(`No input labelled ${label}: ${view.text()}`);
	return input;
};

const pageText = () => document.body.textContent ?? "";
const button = (name: string) =>
	[...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name) ?? null;

/** Jan shares from the dialog; Mia joins with a session of her own. */
async function janShares(opts: { testWith?: boolean; checkOwnKey?: boolean } = {}) {
	const r = relay({ initiator: JAN, responder: MIA });
	const jan = engineWith({ [ID]: s3 });
	const sealConnections = vi.spyOn(jan.engine, "sealConnections");
	if (opts.testWith === false) delete (jan.engine as Partial<DesktopPairing>).testWith;
	if (opts.checkOwnKey === false) delete (jan.engine as Partial<DesktopPairing>).checkOwnKey;
	world.engine = jan.engine;
	world.transport = r.transport;
	const mia = new PairSession({
		engine: engineWith({}).engine,
		transport: r.transport,
		ownUserId: async () => MIA.userId,
	});
	const view = await render(
		<PairDialog start={{ mode: "share" }} connections={[SHELF]} onClose={vi.fn()} />,
	);
	return { view, mia, sealConnections };
}

async function miaJoins(view: Rendered, mia: PairSession) {
	await waitFor(
		view,
		() => document.querySelector('[data-testid="pair-code"]') !== null,
		"the code",
	);
	const typed = document.querySelector('[data-testid="pair-code"]')?.textContent ?? "";
	const code = parsePairInput(typed) as PairCode;
	await act(async () => {
		await mia.join(code);
		await mia.acceptSender(true);
	});
	await waitFor(view, () => pageText().includes("Does Mia's screen show"), "the check");
}

describe("PairDialog wording (LESE-377)", () => {
	it("fits receiving a friend's storage, not only devices of one account", async () => {
		world.engine = engineWith({}).engine;
		for (const start of [{ mode: "choose" }, { mode: "enter" }] as const) {
			const view = await render(<PairDialog start={start} connections={[]} onClose={vi.fn()} />);
			expect(pageText()).toContain("receive storage a friend shares with you");
			expect(pageText()).not.toContain("must be signed in to the same account");
			view.unmount();
		}
	});
});

describe("PairDialog sharing with someone (LESE-368)", () => {
	it("asks for the key and shows the warning before the code, then sends once both confirm", async () => {
		const { view, mia, sealConnections } = await janShares();
		expect(document.querySelector('[data-testid="pair-code"]')).toBeNull();
		expect(pageText()).toContain("That also signs out your own devices");
		await click(button("Show code") as HTMLElement);

		await miaJoins(view, mia);
		expect(pageText()).toContain("You're sending Mia: Shelf");
		await click(button("Yes, send") as HTMLElement);
		await act(async () => {
			await mia.confirm(true);
		});

		const received = await until(mia, "received");
		if (received.step !== "received") throw new Error("not received");
		expect(received.peer).toEqual(JAN);
		expect(sealConnections).toHaveBeenCalledOnce();
		view.unmount();
	}, 15_000);

	it("marks her own key typed as a different one before the code is shown (LESE-377)", async () => {
		const { view } = await janShares();
		const other = document.querySelector<HTMLElement>('[role="radio"][value="other"]');
		if (!other) throw new Error("no different-key option");
		await click(other);
		await type(inputLabelled(view, "Access key ID"), "AKIAOTHER");
		await type(inputLabelled(view, "Secret access key"), s3.secretAccessKey);
		await click(button("Show code") as HTMLElement);
		await waitFor(
			view,
			() => inputLabelled(view, "Access key ID").getAttribute("aria-invalid") === "true",
			"the field error",
		);
		expect(document.querySelector('[data-testid="pair-code"]')).toBeNull();
		expect(button("Show code")).not.toBeNull();
		view.unmount();
	});

	it("brings the key form back with the field marked when an older preload lets her own key through to sending", async () => {
		const { view, mia } = await janShares({ checkOwnKey: false });
		const other = document.querySelector<HTMLElement>('[role="radio"][value="other"]');
		if (!other) throw new Error("no different-key option");
		await click(other);
		await type(inputLabelled(view, "Access key ID"), "AKIAOTHER");
		await type(inputLabelled(view, "Secret access key"), s3.secretAccessKey);
		await click(button("Show code") as HTMLElement);

		await miaJoins(view, mia);
		await click(button("Yes, send") as HTMLElement);
		await act(async () => {
			await mia.confirm(true);
		});

		await waitFor(view, () => button("Send") !== null, "the key form again");
		expect(inputLabelled(view, "Access key ID").getAttribute("aria-invalid")).toBe("true");
		expect(mia.current.step).toBe("paired");
		view.unmount();
	}, 15_000);

	it("offers Test only where the engine can test a typed key", async () => {
		for (const testWith of [true, false]) {
			const { view } = await janShares({ testWith });
			const other = document.querySelector<HTMLElement>('[role="radio"][value="other"]');
			if (!other) throw new Error("no different-key option");
			await click(other);
			expect(button("Test") !== null).toBe(testWith);
			view.unmount();
		}
	});
});
