import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { libraryNotice } from "../library-notice";

const web = {
	isSubPage: false,
	isWebBuild: true,
	isWeb: true,
	isLoggedIn: false,
	isLocalNoticeDismissed: false,
	withheldBookCount: 0,
	dismissedWithheldCount: 0,
};

describe("libraryNotice", () => {
	it("shows only the local-storage warning to a signed-out web reader", () => {
		expect(libraryNotice(web)).toBe("local-storage");
	});

	it("falls back to the web-limits line once signed in or dismissed", () => {
		expect(libraryNotice({ ...web, isLoggedIn: true })).toBe("web-limits");
		expect(libraryNotice({ ...web, isLocalNoticeDismissed: true })).toBe("web-limits");
	});

	it("shows nothing on a collection or shelf sub-page, or in the app", () => {
		expect(libraryNotice({ ...web, isSubPage: true })).toBeNull();
		expect(libraryNotice({ ...web, isWebBuild: false, isWeb: false })).toBeNull();
	});

	it("hints at an app update while the server withholds books, until dismissed at that count", () => {
		const app = { ...web, isWebBuild: false, isWeb: false, isLoggedIn: true };
		expect(libraryNotice({ ...app, withheldBookCount: 2 })).toBe("app-update");
		expect(libraryNotice({ ...app, withheldBookCount: 2, dismissedWithheldCount: 2 })).toBeNull();
		expect(libraryNotice({ ...app, withheldBookCount: 3, dismissedWithheldCount: 2 })).toBe(
			"app-update",
		);
		expect(libraryNotice({ ...app, withheldBookCount: 2, isSubPage: true })).toBeNull();
	});

	it("hints before the session is checked: sign-out clears the count, so a stored one is this account's", () => {
		const app = { ...web, isWebBuild: false, isWeb: false, isLoggedIn: false };
		expect(libraryNotice({ ...app, withheldBookCount: 2 })).toBe("app-update");
	});

	it("shows no update hint when nothing is withheld", () => {
		const app = { ...web, isWebBuild: false, isWeb: false, isLoggedIn: true };
		expect(libraryNotice(app)).toBeNull();
	});
});

describe("library notice placement", () => {
	// The library page is too large to render here; its source order is its layout order.
	const page = readFileSync(resolve(__dirname, "../index.tsx"), "utf8");
	const at = (needle: string) => {
		const index = page.indexOf(needle);
		expect(index, needle).toBeGreaterThan(-1);
		return index;
	};

	it("puts every notice between the Library header and the toolbar, so the filter bar opens below it", () => {
		const header = at('title="Library"');
		const toolbar = at("<PageToolbar>");
		for (const kind of ["local-storage", "app-update", "web-limits"]) {
			const notice = at(`notice === "${kind}"`);
			expect(notice).toBeGreaterThan(header);
			expect(notice).toBeLessThan(toolbar);
		}
		expect(at("<FilterBar")).toBeGreaterThan(toolbar);
	});
});
