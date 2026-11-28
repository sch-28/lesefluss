import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const navigate = vi.fn();
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	useNavigate: () => navigate,
}));

const flushPendingSaves = vi.fn(async () => {});
vi.mock("@/services/db", () => ({ flushPendingSaves: () => flushPendingSaves() }));

let continueReading: {
	book: { title: string; finishedAt: number | null };
	open: () => void;
} | null = null;
vi.mock("@/hooks/use-continue-reading", () => ({ useContinueReading: () => continueReading }));

let flushHandler: (() => Promise<void>) | null = null;
let actionHandler: ((action: "continue" | "settings") => void) | null = null;
const setContinueBook = vi.fn(async (_title: string | null) => {});
vi.mock("@/services/desktop", () => ({
	getDesktopBridge: () => ({
		lifecycle: {
			onFlushRequest: (handler: () => Promise<void>) => {
				flushHandler = handler;
				return () => {
					flushHandler = null;
				};
			},
		},
		tray: {
			setContinueBook,
			onAction: (handler: (action: "continue" | "settings") => void) => {
				actionHandler = handler;
				return () => {
					actionHandler = null;
				};
			},
		},
	}),
}));

const { DesktopShellSync } = await import("../desktop-shell-sync");

let rendered: Rendered | null = null;

beforeEach(() => {
	navigate.mockClear();
	flushPendingSaves.mockClear();
	setContinueBook.mockClear();
	continueReading = null;
});

afterEach(() => {
	rendered?.unmount();
	rendered = null;
});

describe("DesktopShellSync", () => {
	it("saves pending reading positions when the shell asks before a quit or hide", async () => {
		rendered = await render(<DesktopShellSync />);
		await flushHandler?.();
		expect(flushPendingSaves).toHaveBeenCalledOnce();

		rendered.unmount();
		rendered = null;
		expect(flushHandler).toBeNull();
	});

	it("offers Continue only for a book still in progress, and opens it from the tray", async () => {
		const open = vi.fn();
		continueReading = { book: { title: "Dune", finishedAt: null }, open };
		rendered = await render(<DesktopShellSync />);
		expect(setContinueBook).toHaveBeenLastCalledWith("Dune");

		actionHandler?.("continue");
		expect(open).toHaveBeenCalledOnce();

		continueReading = { book: { title: "Dune", finishedAt: 1 }, open };
		await rendered.rerender(<DesktopShellSync />);
		expect(setContinueBook).toHaveBeenLastCalledWith(null);
	});

	it("opens Settings from the tray", async () => {
		rendered = await render(<DesktopShellSync />);
		actionHandler?.("settings");
		expect(navigate).toHaveBeenCalledWith({ to: "/tabs/settings" });
	});
});
