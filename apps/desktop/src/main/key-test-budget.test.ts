import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	pairKeyTests: [] as unknown[],
	connectorDraftTests: [] as unknown[],
}));

vi.mock("electron", () => ({
	app: { getPath: () => "/tmp", getAppPath: () => "/tmp", isPackaged: false },
	dialog: { showMessageBox: vi.fn() },
	ipcMain: { handle: vi.fn(), on: vi.fn() },
	safeStorage: {},
}));
vi.mock("./ipc", () => ({ senderWindow: () => null }));
vi.mock("./protocol", () => ({ APP_ORIGIN: "app://localhost" }));
vi.mock("./pairing-calls", () => ({
	createPairCallHandler: (_engine: unknown, opts: { keyTests?: unknown }) => {
		state.pairKeyTests.push(opts.keyTests);
		return async () => null;
	},
	markingSharedSaves: (engine: unknown) => engine,
}));
vi.mock("./connector-http", async (original) => ({
	...(await original<typeof import("./connector-http")>()),
	createConnectorHttp: (opts: { draftTests?: unknown }) => {
		state.connectorDraftTests.push(opts.draftTests);
		return { open: vi.fn(), read: vi.fn(), cancel: vi.fn(), drop: vi.fn() };
	},
}));

const { registerConnectorHandlers } = await import("./connectors");
const { registerPairingHandlers } = await import("./pairing");
const { pageKeyTests } = await import("./key-test-budget");

describe("the page's key tests", () => {
	beforeEach(() => {
		state.pairKeyTests = [];
		state.connectorDraftTests = [];
	});

	it("pairing's key test and a draft's Test connection draw on one budget (LESE-395)", () => {
		registerPairingHandlers();
		registerConnectorHandlers();
		expect(state.pairKeyTests).toHaveLength(1);
		expect(state.pairKeyTests[0]).toBe(pageKeyTests);
		expect(state.connectorDraftTests.filter((budget) => budget === pageKeyTests)).toHaveLength(1);
	});
});
