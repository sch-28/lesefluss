// @vitest-environment node
import { DEFAULT_SETTINGS, SYNCED_SETTING_KEYS } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { statusLineFor, withStatusItem } from "./reader-status-line";

describe("the status line setting", () => {
	it("is off by default with page, percent, left in chapter and clock", () => {
		expect(statusLineFor(undefined)).toEqual({
			isOn: false,
			items: ["page", "percent", "chapterLeft", "clock"],
		});
	});

	it("drops unknown names and reads an empty list as the default", () => {
		const read = (readerStatusItems: string) =>
			statusLineFor({ readerStatusLine: true, readerStatusItems }).items;
		expect(read("battery,future,clock")).toEqual(["clock", "battery"]);
		expect(read("")).toEqual(DEFAULT_SETTINGS.READER_STATUS_ITEMS.split(","));
	});

	it("adds and removes an item but keeps the last one", () => {
		expect(withStatusItem(["page", "clock"], "battery", true)).toBe("page,clock,battery");
		expect(withStatusItem(["page", "clock"], "page", false)).toBe("clock");
		expect(withStatusItem(["clock"], "clock", false)).toBe("clock");
	});

	it("stays on this device: neither key syncs", () => {
		const synced: readonly string[] = SYNCED_SETTING_KEYS;
		expect(synced).not.toContain("readerStatusLine");
		expect(synced).not.toContain("readerStatusItems");
	});
});
