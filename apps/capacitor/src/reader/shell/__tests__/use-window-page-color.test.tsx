import { createElement, type RefObject, useEffect, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const native = vi.hoisted(() => ({ setPageColor: vi.fn(async () => {}) }));
vi.mock("@capacitor/core", () => ({
	Capacitor: { getPlatform: () => "android", isNativePlatform: () => true },
	registerPlugin: () => native,
}));

const { toHexColor } = await import("@/services/reader-window");
const { useWindowPageColor } = await import("../use-window-page-color");

/** A canvas that paints what it is given, as the WebView's does for any CSS colour. */
function paintingCanvas(rgba: (fill: string) => number[]) {
	let fill = "";
	const context = {
		set fillStyle(value: string) {
			fill = value;
		},
		fillRect: () => {},
		getImageData: () => ({ data: Uint8ClampedArray.from(rgba(fill)) }),
	};
	return vi
		.spyOn(HTMLCanvasElement.prototype, "getContext")
		.mockReturnValue(context as unknown as CanvasRenderingContext2D);
}

let mounted: Rendered | null = null;
afterEach(() => {
	mounted?.unmount();
	mounted = null;
	vi.restoreAllMocks();
	native.setPageColor.mockClear();
});

describe("the page colour beside a fullscreen page (LESE-392)", () => {
	it("reads any colour the WebView paints as #rrggbb, and nothing for a transparent one", () => {
		paintingCanvas((fill) => (fill === "transparent" ? [0, 0, 0, 0] : [254, 246, 228, 255]));
		expect(toHexColor("oklch(0.97 0.02 85)")).toBe("#fef6e4");
		expect(toHexColor("transparent")).toBeNull();
		expect(toHexColor("")).toBeNull();
	});

	it("sends the shell's colour once the theme has painted it, and again on a theme change", async () => {
		paintingCanvas((fill) => (fill === "rgb(0, 0, 0)" ? [0, 0, 0, 255] : [255, 255, 255, 255]));
		const Shell = ({
			theme,
			shell,
		}: {
			theme: string;
			shell: RefObject<HTMLDivElement | null>;
		}) => {
			useWindowPageColor(shell, theme);
			return createElement("div", { ref: shell });
		};
		// Like ThemeProvider: the colour arrives in a parent's effect, after the shell's own.
		const App = ({ theme }: { theme: string }) => {
			const shell = useRef<HTMLDivElement>(null);
			useEffect(() => {
				if (shell.current)
					shell.current.style.backgroundColor =
						theme === "dark" ? "rgb(0, 0, 0)" : "rgb(255, 255, 255)";
			}, [theme]);
			return createElement(Shell, { theme, shell });
		};
		mounted = await render(createElement(App, { theme: "light" }));
		await vi.waitFor(() =>
			expect(native.setPageColor).toHaveBeenLastCalledWith({ color: "#ffffff" }),
		);
		await mounted.rerender(createElement(App, { theme: "dark" }));
		await vi.waitFor(() =>
			expect(native.setPageColor).toHaveBeenLastCalledWith({ color: "#000000" }),
		);
		expect(native.setPageColor).toHaveBeenCalledTimes(2);
	});
});
