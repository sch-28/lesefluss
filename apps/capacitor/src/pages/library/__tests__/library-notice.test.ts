import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isWithheldOnlyLibrary, libraryNotice } from "../library-notice";

const web = {
	isSubPage: false,
	isWebBuild: true,
	isBrowser: true,
	isLoggedIn: false,
	isLocalNoticeDismissed: false,
	hasNewWithheld: false,
	isServerOlder: false,
	isSyncFailing: false,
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
		expect(libraryNotice({ ...web, isWebBuild: false, isBrowser: false })).toBeNull();
	});

	it("hints at an app update while a book is withheld that the hint was not dismissed for", () => {
		const app = { ...web, isWebBuild: false, isBrowser: false, isLoggedIn: true };
		expect(libraryNotice({ ...app, hasNewWithheld: true })).toBe("app-update");
		expect(libraryNotice({ ...app, hasNewWithheld: true, isSubPage: true })).toBeNull();
	});

	it("hints before the session is checked: sign-out clears the count, so a stored one is this account's", () => {
		const app = { ...web, isWebBuild: false, isBrowser: false, isLoggedIn: false };
		expect(libraryNotice({ ...app, hasNewWithheld: true })).toBe("app-update");
	});

	it("says the sync server is older before any update hint, in the app and on the web", () => {
		const app = { ...web, isWebBuild: false, isBrowser: false, isLoggedIn: true };
		expect(libraryNotice({ ...app, isServerOlder: true, hasNewWithheld: true })).toBe(
			"server-older",
		);
		expect(libraryNotice({ ...web, isLoggedIn: true, isServerOlder: true })).toBe("server-older");
		expect(libraryNotice({ ...app, isServerOlder: true, isSubPage: true })).toBeNull();
	});

	it("says syncs keep failing after an older server and before an update hint (LESE-422)", () => {
		const app = { ...web, isWebBuild: false, isBrowser: false, isLoggedIn: true };
		expect(libraryNotice({ ...app, isSyncFailing: true, hasNewWithheld: true })).toBe(
			"sync-failing",
		);
		expect(libraryNotice({ ...app, isSyncFailing: true, isServerOlder: true })).toBe(
			"server-older",
		);
		expect(libraryNotice({ ...app, isSyncFailing: true, isSubPage: true })).toBeNull();
	});

	it("shows no update hint when nothing is withheld", () => {
		const app = { ...web, isWebBuild: false, isBrowser: false, isLoggedIn: true };
		expect(libraryNotice(app)).toBeNull();
	});
});

describe("isWithheldOnlyLibrary", () => {
	const empty = { isEmptyLibrary: true, isSubPage: false, withheldBookCount: 2 };

	it("is an empty library whose every book needs a newer build", () => {
		expect(isWithheldOnlyLibrary(empty)).toBe(true);
	});

	it("is not a library that shows books, a sub-page, or one with nothing withheld", () => {
		expect(isWithheldOnlyLibrary({ ...empty, isEmptyLibrary: false })).toBe(false);
		expect(isWithheldOnlyLibrary({ ...empty, isSubPage: true })).toBe(false);
		expect(isWithheldOnlyLibrary({ ...empty, withheldBookCount: 0 })).toBe(false);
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
		for (const kind of [
			"local-storage",
			"server-older",
			"sync-failing",
			"app-update",
			"web-limits",
		]) {
			const notice = at(`notice === "${kind}"`);
			expect(notice).toBeGreaterThan(header);
			expect(notice).toBeLessThan(toolbar);
		}
		expect(at("<FilterBar")).toBeGreaterThan(toolbar);
	});
});
