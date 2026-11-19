import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { IphoneSection } from "../iphone-section";

describe("IphoneSection", () => {
	it("leads iPhone users to the web app's Home Screen guide and says what the web app cannot do", () => {
		document.body.innerHTML = renderToString(<IphoneSection />);
		const section = document.getElementById("iphone") as HTMLElement;
		expect(section.querySelector("h2")?.textContent).toBe("Add Lesefluss to your Home Screen");
		const link = [...section.querySelectorAll("a")].find(
			(a) => a.textContent === "Open the web app",
		);
		expect(link?.getAttribute("href")).toBe("/app/?install=ios");
		const limits = [...section.querySelectorAll("ul > li")].map((li) => li.textContent);
		expect(limits).toContain("Listening in the background and on the lock screen");
		expect(limits).toContain("Scanning a folder for books");
	});
});
