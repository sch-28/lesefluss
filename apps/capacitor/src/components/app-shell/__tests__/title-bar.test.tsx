import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../../test/render";

type Frame = { frame: "system" } | { frame: "custom"; controls: "all" | "close" | "native" };
const shell = vi.hoisted(() => ({
	frame: { frame: "custom", controls: "all" } as Frame,
	maximizeListeners: new Set<(value: boolean) => void>(),
	minimize: vi.fn(async () => {}),
	toggleMaximize: vi.fn(async () => {}),
	close: vi.fn(async () => {}),
}));

vi.mock("@/services/desktop", () => {
	const windowControls = () => ({
		frame: shell.frame,
		minimize: shell.minimize,
		toggleMaximize: shell.toggleMaximize,
		close: shell.close,
		isMaximized: async () => false,
		onMaximizeChange: (handler: (value: boolean) => void) => {
			shell.maximizeListeners.add(handler);
			return () => shell.maximizeListeners.delete(handler);
		},
	});
	let bridge: { platform: string; window: ReturnType<typeof windowControls> } | null = null;
	return {
		getDesktopBridge: () => {
			if (bridge?.window.frame !== shell.frame)
				bridge = { platform: "linux", window: windowControls() };
			return bridge;
		},
		customFrame: () => (shell.frame.frame === "custom" ? shell.frame : null),
	};
});
vi.mock("@tanstack/react-router", async (original) => ({
	...(await original<typeof import("@tanstack/react-router")>()),
	useRouter: () => ({}),
}));
vi.mock("../nav-items", () => ({
	NAV_ITEMS: [{ to: "/tabs/library", label: "Library" }],
	useActiveNavTo: () => "/tabs/library",
}));

const { TITLE_BAR_CLASS, TitleBar } = await import("../title-bar");
const { WindowControls } = await import("../window-controls");
const { PageHeader } = await import("../page-header");

let rendered: Rendered | undefined;
beforeEach(() => {
	shell.frame = { frame: "custom", controls: "all" };
});
afterEach(() => {
	rendered?.unmount();
	rendered = undefined;
	vi.clearAllMocks();
});

describe("the desktop title bar (LESE-126.1, mockup B)", () => {
	it("names the app and the page, drags the window, and pushes the app below it while shown", async () => {
		rendered = await render(<TitleBar />);
		expect(rendered.text()).toContain("Lesefluss");
		expect(rendered.text()).toContain("Library");
		expect(rendered.container.querySelector("[data-window-drag]")).not.toBeNull();
		expect(document.documentElement.classList.contains(TITLE_BAR_CLASS)).toBe(true);
		rendered.unmount();
		rendered = undefined;
		expect(document.documentElement.classList.contains(TITLE_BAR_CLASS)).toBe(false);
	});

	it("draws nothing when the desktop draws the frame", async () => {
		shell.frame = { frame: "system" };
		rendered = await render(<TitleBar />);
		expect(rendered.container.innerHTML).toBe("");
		expect(document.documentElement.classList.contains(TITLE_BAR_CLASS)).toBe(false);
	});
});

describe("WindowControls", () => {
	it("minimises, maximises and closes, and swaps to Restore when the window maximises", async () => {
		rendered = await render(<WindowControls frame={{ frame: "custom", controls: "all" }} />);
		await click(rendered.getButton("Minimize"));
		await click(rendered.getButton("Maximize"));
		await click(rendered.getButton("Close"));
		expect(shell.minimize).toHaveBeenCalledOnce();
		expect(shell.toggleMaximize).toHaveBeenCalledOnce();
		expect(shell.close).toHaveBeenCalledOnce();
		await act(async () => {
			for (const listener of shell.maximizeListeners) listener(true);
		});
		expect(rendered.queryButton("Restore")).not.toBeNull();
	});

	it("keeps only close on a tiling desktop and leaves Windows' own buttons their room", async () => {
		rendered = await render(<WindowControls frame={{ frame: "custom", controls: "close" }} />);
		expect(rendered.queryButton("Minimize")).toBeNull();
		expect(rendered.queryButton("Close")).not.toBeNull();
		await rendered.rerender(<WindowControls frame={{ frame: "custom", controls: "native" }} />);
		expect(rendered.container.querySelectorAll("button")).toHaveLength(0);
		expect(rendered.container.querySelector("[aria-hidden]")).not.toBeNull();
	});
});

describe("a header that is the window's title bar (the reader, mockup B)", () => {
	const header = () => <PageHeader title="Pride and Prejudice" width="text" isWindowBar />;

	it("carries the window buttons, drags the window, and the app's own bar steps aside", async () => {
		rendered = await render(
			<>
				<TitleBar />
				{header()}
			</>,
		);
		expect(rendered.queryButton("Minimize")).not.toBeNull();
		expect(rendered.container.querySelectorAll("button[aria-label='Close']")).toHaveLength(1);
		expect(rendered.container.querySelector("header")?.hasAttribute("data-window-drag")).toBe(true);
		expect(rendered.text()).not.toContain("Library");
		expect(document.documentElement.classList.contains(TITLE_BAR_CLASS)).toBe(false);
	});

	it("brings the app's bar back once that header is gone (the classic reader, other pages)", async () => {
		rendered = await render(
			<>
				<TitleBar />
				{header()}
			</>,
		);
		await rendered.rerender(<TitleBar />);
		expect(rendered.text()).toContain("Library");
		expect(document.documentElement.classList.contains(TITLE_BAR_CLASS)).toBe(true);
	});

	it("is a plain header when the desktop draws the frame, and on the web", async () => {
		shell.frame = { frame: "system" };
		rendered = await render(header());
		expect(rendered.container.querySelector("[data-window-drag]")).toBeNull();
		expect(rendered.queryButton("Close")).toBeNull();
	});
});
