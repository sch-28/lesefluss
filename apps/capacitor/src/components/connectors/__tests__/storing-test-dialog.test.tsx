import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "../../../services/connectors/connections";
import type { WriteProbe } from "../../../services/connectors/write-access";
import { click, type Rendered, render } from "../../../test/render";

const probe = vi.hoisted(() => ({ next: null as WriteProbe | null }));

vi.mock("../../../hooks/use-media-query", () => ({ useDesktopOverlay: () => false }));
vi.mock(
	"@lesefluss/ui/drawer",
	async () => (await import("../../../test/overlay-mocks")).drawerModule,
);
vi.mock("../../../services/connectors/web-connections", async (actual) => ({
	...(await actual<typeof import("../../../services/connectors/web-connections")>()),
	IN_BROWSER: true,
}));
vi.mock("../../../services/connectors/write-access", async (actual) => {
	const real = await actual<typeof import("../../../services/connectors/write-access")>();
	return {
		...real,
		probeWriteAccess: vi.fn(async (c: { id: string }) => {
			const result = probe.next as WriteProbe;
			if (result.ok) real.writeAccess.set(c.id, result.access);
			return result;
		}),
	};
});

const { StoringTestDialog } = await import("../storing-test-dialog");

const shelf: Connection = {
	id: "c1",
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

let view: Rendered | undefined;
beforeEach(() => localStorage.clear());
afterEach(() => view?.unmount());

async function testWith(result: WriteProbe) {
	probe.next = result;
	view = await render(<StoringTestDialog connection={shelf} onClose={() => {}} />);
	await click(view.getButton("Test storing books"));
	return view.container.textContent ?? "";
}

describe("the storing test dialog (LESE-397.1)", () => {
	it.each([
		["store-and-remove", "Can store books here"],
		["store-only", "Can store, can't remove"],
		["read-only", "Read only"],
	] as const)("says what the test found: %s", async (access, text) => {
		expect(await testWith({ ok: true, access })).toContain(text);
		expect(view?.getButton("Test again")).toBeTruthy();
	});

	it("names the write CORS rule when the browser hides the answer", async () => {
		const text = await testWith({
			ok: false,
			part: "cors",
			detail: "No readable answer",
			corsWrite: true,
		});
		expect(text).toContain("No readable answer");
		expect(text).toMatch(/PUT/);
		expect(text).toMatch(/DELETE/);
	});
});
