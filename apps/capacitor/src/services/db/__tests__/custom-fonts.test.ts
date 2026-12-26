// @vitest-environment node
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

const { addAndPickFont, addFontFile, loadCustomFonts, removeFont, renameFont, restoreFont } =
	await import("../hooks/use-custom-fonts");
const { removeCustomFont } = await import("../queries/custom-fonts");
const { getSettings, saveSettings } = await import("../queries/settings");
const { registeredCustomFont } = await import("../../../theme/custom-fonts");
const { sfntWithNames } = await import("../../../theme/__tests__/sfnt-fixture");

function fontFile(name: string, head: string, fill = 1): File {
	const bytes = new Uint8Array(64).fill(fill);
	bytes.set([...head].map((c) => c.charCodeAt(0)));
	return new File([bytes], name);
}

describe("added fonts on this device", () => {
	beforeEach(() => {
		raw.exec("DELETE FROM custom_fonts");
	});

	it("stores a font file once, named after the file, and lists it for the reader", async () => {
		const first = await addFontFile(fontFile("My_Font.otf", "OTTO"), 10);
		const again = await addFontFile(fontFile("Copy.otf", "OTTO"), 20);
		expect(first.ok && again.ok && first.id === again.id).toBe(true);
		const fonts = await loadCustomFonts();
		expect(fonts.map((f) => [f.value, f.label])).toEqual([[first.ok && first.id, "My Font"]]);
		expect(raw.prepare("SELECT format FROM custom_fonts").get()).toEqual({ format: "otf" });
	});

	it("names a font from its own family name before the file name (LESE-416.3)", async () => {
		const bytes = sfntWithNames([
			{ platform: 3, language: 0x409, id: 1, text: "Atkinson Hyperlegible" },
		]);
		const added = await addFontFile(new File([bytes], "AtkinsonHyperlegible-Regular.ttf"));
		if (!added.ok) throw new Error("not added");
		expect((await loadCustomFonts()).map((f) => f.label)).toEqual(["Atkinson Hyperlegible"]);
	});

	it("renames a font, trimmed and capped, and ignores a blank name (LESE-416.3)", async () => {
		const added = await addFontFile(fontFile("Old.ttf", "true", 4));
		if (!added.ok) throw new Error("not added");
		await loadCustomFonts();
		await renameFont({ id: added.id, name: `  ${"N".repeat(80)}  ` });
		const [renamed] = await loadCustomFonts();
		expect(renamed.label).toBe("N".repeat(60));
		expect(raw.prepare("SELECT name FROM custom_fonts").get()).toEqual({ name: "N".repeat(60) });
		await renameFont({ id: added.id, name: "   " });
		expect(raw.prepare("SELECT name FROM custom_fonts").get()).toEqual({ name: "N".repeat(60) });
	});

	it("refuses a file that is not a font and stores nothing", async () => {
		const result = await addFontFile(fontFile("notes.ttf", "%PDF"));
		expect(result).toEqual({ ok: false, message: "That file is not a TTF, OTF or WOFF2 font." });
		expect(await loadCustomFonts()).toEqual([]);
	});

	it("forgets a removed font", async () => {
		const added = await addFontFile(fontFile("A.ttf", "true", 2));
		if (!added.ok) throw new Error("not added");
		await removeCustomFont(added.id);
		expect(await loadCustomFonts()).toEqual([]);
	});

	it("refuses a file over the limit by its size, before reading it", async () => {
		const big = fontFile("Huge.ttf", "true");
		Object.defineProperty(big, "size", { value: 6 * 1024 * 1024 });
		const read = vi.spyOn(big, "arrayBuffer");
		expect(await addFontFile(big)).toEqual({
			ok: false,
			message: "That font file is larger than 5 MB.",
		});
		expect(read).not.toHaveBeenCalled();
	});
});

describe("adding and removing the reader's font", () => {
	afterEach(() => vi.unstubAllGlobals());

	beforeEach(async () => {
		raw.exec("DELETE FROM custom_fonts");
		await getSettings();
		await saveSettings({ readerFontFamily: "literata", readerCustomFont: null });
		// Node has no document.fonts; removal skips the face it never added.
		vi.stubGlobal("document", {});
	});

	it("picks an added font on this device only, leaving the synced built-in pick", async () => {
		const added = await addAndPickFont(fontFile("Mine.ttf", "true", 3));
		if (!added.ok) throw new Error("not added");
		expect(await getSettings()).toMatchObject({
			readerCustomFont: added.id,
			readerFontFamily: "literata",
		});
		await loadCustomFonts();
		expect(registeredCustomFont(added.id)?.stack).toMatch(/^"LF Custom [0-9a-f]{12}", sans-serif$/);
	});

	it("keeps the current font when the file is refused", async () => {
		const kept = await addAndPickFont(fontFile("Mine.ttf", "true", 4));
		if (!kept.ok) throw new Error("not added");
		const refused = await addAndPickFont(fontFile("photo.ttf", "\xff\xd8\xff\xe0"));
		expect(refused.ok).toBe(false);
		expect((await getSettings()).readerCustomFont).toBe(kept.id);
	});

	it("puts the reader back on its built-in font when the picked font is removed", async () => {
		const added = await addAndPickFont(fontFile("Mine.ttf", "true", 5));
		if (!added.ok) throw new Error("not added");
		await loadCustomFonts();
		await removeFont(added.id);
		expect(await getSettings()).toMatchObject({
			readerCustomFont: null,
			readerFontFamily: "literata",
		});
		expect(registeredCustomFont(added.id)?.stack).toBeUndefined();
	});

	it("leaves the pick alone when another added font is removed", async () => {
		const other = await addFontFile(fontFile("Other.ttf", "true", 6));
		const picked = await addAndPickFont(fontFile("Mine.ttf", "true", 7));
		if (!other.ok || !picked.ok) throw new Error("not added");
		await removeFont(other.id);
		expect((await getSettings()).readerCustomFont).toBe(picked.id);
	});

	it("undoes a removal: the font and the pick come back", async () => {
		const added = await addAndPickFont(fontFile("Mine.ttf", "true", 8));
		if (!added.ok) throw new Error("not added");
		const removed = await removeFont(added.id);
		if (!removed) throw new Error("nothing removed");
		await restoreFont(removed);
		expect((await loadCustomFonts()).map((f) => [f.value, f.label])).toEqual([[added.id, "Mine"]]);
		expect((await getSettings()).readerCustomFont).toBe(added.id);
	});
});
