import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DESKTOP_BUILDS, DesktopSection } from "../desktop-section";

function render(release: string | null) {
	document.body.innerHTML = renderToString(<DesktopSection release={release} />);
	const section = document.getElementById("desktop") as HTMLElement;
	const card = (id: string) => section.querySelector(`[data-build="${id}"]`) as HTMLElement;
	return { section, card };
}

describe("DesktopSection", () => {
	it("offers the AppImage, the deb and the Windows installer, each with its caveat", () => {
		const { card } = render(null);
		expect(card("appimage").textContent).toContain("libfuse2");
		expect(card("deb").textContent).toContain("Does not update itself");
		expect(card("windows").textContent).toContain("SmartScreen");
		expect(card("windows").textContent).toContain("Run anyway");
	});

	it("links no file before the first desktop release, only the releases page", () => {
		const { section } = render(null);
		const hrefs = [...section.querySelectorAll("a")].map((a) => a.getAttribute("href"));
		expect(hrefs).toEqual(["https://github.com/sch-28/lesefluss/releases"]);
		expect(section.textContent).toContain("Coming with 3.1");
	});

	it("links each build to its file on the release, named as electron-builder names it", () => {
		const { card } = render("3.1.0");
		const href = (id: string) => card(id).querySelector("a")?.getAttribute("href");
		const base = "https://github.com/sch-28/lesefluss/releases/download/v3.1.0";
		expect(href("appimage")).toBe(`${base}/Lesefluss-3.1.0-x86_64.AppImage`);
		expect(href("deb")).toBe(`${base}/lesefluss_3.1.0_amd64.deb`);
		expect(href("windows")).toBe(`${base}/Lesefluss-Setup-3.1.0.exe`);
		expect(DESKTOP_BUILDS).toHaveLength(3);
	});
});
