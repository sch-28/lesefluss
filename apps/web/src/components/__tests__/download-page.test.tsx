import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Route } from "~/routes/download/index";

describe("download page", () => {
	it("points iPhone visitors from the Android hero to the iPhone section", () => {
		const Page = Route.options.component as () => React.ReactElement;
		document.body.innerHTML = renderToString(<Page />);
		const hero = document.querySelector("section") as HTMLElement;
		const link = [...hero.querySelectorAll("a")].find((a) => a.textContent === "On iPhone?");
		expect(link?.getAttribute("href")).toBe("#iphone");
		expect(document.getElementById("iphone")).not.toBeNull();
	});

	it("points Linux and Windows visitors to the desktop section", () => {
		const Page = Route.options.component as () => React.ReactElement;
		document.body.innerHTML = renderToString(<Page />);
		const hero = document.querySelector("section") as HTMLElement;
		const link = [...hero.querySelectorAll("a")].find(
			(a) => a.textContent === "On Linux or Windows?",
		);
		expect(link?.getAttribute("href")).toBe("#desktop");
		expect(document.getElementById("desktop")).not.toBeNull();
	});
});
