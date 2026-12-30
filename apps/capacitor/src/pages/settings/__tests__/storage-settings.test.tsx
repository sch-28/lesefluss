import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "@/services/connectors/connections";
import { click, type Rendered, render } from "@/test/render";

const world = vi.hoisted(() => ({
	serverShares: false,
	pairStarts: [] as unknown[],
}));

vi.mock("@/components/app-shell/page-header", () => ({ PageHeader: () => null }));
vi.mock("@/services/connectors/secure-store", () => ({
	KEYS_STAY_IN_TAB: false,
	KEYS_READ_BACK: true,
	SECURE_STORE_AVAILABLE: true,
}));
vi.mock("@/services/connectors/web-connections", () => ({
	IN_BROWSER: false,
	WEB_PROVIDERS_IN_WORDS: "",
}));
vi.mock("@/services/db/hooks/use-server-shares-connectors", () => ({
	useServerSharesConnectors: () => world.serverShares,
}));
vi.mock("@/contexts/sync-context", () => ({
	useSyncContext: () => ({ isLoggedIn: true }),
}));
vi.mock("@/services/db/hooks/use-server-moves-places", () => ({
	useServerMovesPlaces: () => true,
}));
vi.mock("@/services/pairing", () => ({
	onPendingPairCode: () => () => {},
	takePendingPairCode: () => null,
}));
vi.mock("@/components/connectors/pair-dialog", () => ({
	PairDialog: ({ start }: { start: unknown }) => {
		if (start) world.pairStarts.push(start);
		return null;
	},
}));
vi.mock("@/components/connectors/connection-sheet", () => ({ ConnectionSheet: () => null }));
vi.mock("@/components/connectors/connection-remove-confirm", () => ({
	ConnectionRemoveConfirm: () => null,
}));
vi.mock("@/components/action-sheet", () => ({
	ActionSheet: ({
		open,
		items,
	}: {
		open: boolean;
		items: { label: string; onSelect: () => void }[];
	}): React.ReactNode =>
		open ? (
			<div data-testid="row-menu">
				{items.map((i) => (
					<button key={i.label} type="button" onClick={i.onSelect}>
						{i.label}
					</button>
				))}
			</div>
		) : null,
}));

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

vi.mock("@/services/db/hooks", () => ({
	queryHooks: {
		useSettings: () => ({ data: { useOwnStorage: true } }),
		useSaveSettings: () => ({ mutate: vi.fn() }),
		useConnections: () => ({ data: [OWN, RECEIVED] }),
		useForgetConnectionKeys: () => ({ mutate: vi.fn() }),
	},
}));

const { default: StorageSettings } = await import("@/pages/settings/storage-settings");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	world.serverShares = false;
	world.pairStarts = [];
});

describe("Your storage page sharing (LESE-376)", () => {
	it("hides every Share where the server does not share connections", async () => {
		view = await render(<StorageSettings />);
		expect(view.queryButton("Share with someone")).toBeNull();
		await click(view.getButton(`More for ${OWN.label}`));
		expect(view.queryButton("Share with someone")).toBeNull();
	});

	it("shares from the top button and from an own row's menu with that connection preselected", async () => {
		world.serverShares = true;
		view = await render(<StorageSettings />);
		expect(view.getButton("Share with someone")).toBeTruthy();
		expect(view.container.querySelector('[aria-label^="Share "]')).toBeNull();
		await click(view.getButton(`More for ${OWN.label}`));
		const shares = [...view.container.querySelectorAll("button")].filter(
			(b) => b.textContent?.trim() === "Share with someone",
		);
		expect(shares).toHaveLength(2);
		const fromMenu = view.container.querySelector<HTMLElement>(
			'[data-testid="row-menu"] button:nth-child(2)',
		);
		expect(fromMenu?.textContent).toBe("Share with someone");
		await click(fromMenu as HTMLElement);
		expect(world.pairStarts.at(-1)).toEqual({ mode: "share", preselect: OWN.id });
	});

	it("offers no Share in a received row's menu", async () => {
		world.serverShares = true;
		view = await render(<StorageSettings />);
		await click(view.getButton(`More for ${RECEIVED.label}`));
		const shares = [...view.container.querySelectorAll("button")].filter(
			(b) => b.textContent?.trim() === "Share with someone",
		);
		expect(shares).toHaveLength(1);
	});
});

describe("New books go to (LESE-397.5)", () => {
	it("shows where new books go, this device until the user picks another", async () => {
		view = await render(<StorageSettings />);
		expect(view.text()).toContain(
			"New books go toThis device. For books you import from a file on this device.",
		);
	});
});
