import { describe, expect, it } from "vitest";
import { isAllowedExternalUrl, scrubAppimageVar } from "./appimage-env";

// The shapes of a real failing AppImage launch (Arch/KDE), with a made-up mount name.
const APPDIR = "/tmp/.mount_LeseflABcdEf";

describe("scrubAppimageVar", () => {
	it("strips appimage entries from XDG_DATA_DIRS", () => {
		const val =
			"/tmp/.mount_LeseflABcdEf/usr/share/:/tmp/.mount_LeseflABcdEf/usr/share:/usr/share:/var/lib/flatpak/exports/share:/usr/local/share:/usr/share";
		expect(scrubAppimageVar(APPDIR, val)).toEqual({
			op: "set",
			value: "/usr/share:/var/lib/flatpak/exports/share:/usr/local/share:/usr/share",
		});
	});

	it("removes fully polluted LD_LIBRARY_PATH (incl. trailing empty entry)", () => {
		const val = "/tmp/.mount_LeseflABcdEf/usr/lib/:/tmp/.mount_LeseflABcdEf/lib64/:";
		expect(scrubAppimageVar(APPDIR, val)).toEqual({ op: "remove" });
	});

	it("keeps system entries in mixed GTK_PATH", () => {
		const val =
			"/tmp/.mount_LeseflABcdEf//usr/lib/x86_64-linux-gnu/gtk-3.0:/usr/lib64/gtk-3.0:/usr/lib/x86_64-linux-gnu/gtk-3.0";
		expect(scrubAppimageVar(APPDIR, val)).toEqual({
			op: "set",
			value: "/usr/lib64/gtk-3.0:/usr/lib/x86_64-linux-gnu/gtk-3.0",
		});
	});

	it("leaves unpolluted XDG_CONFIG_DIRS untouched", () => {
		const val = "/home/reader/.config/kdedefaults:/etc/xdg";
		expect(scrubAppimageVar(APPDIR, val)).toEqual({ op: "keep" });
	});

	it("removes APPDIR itself", () => {
		expect(scrubAppimageVar(APPDIR, APPDIR)).toEqual({ op: "remove" });
	});
});

describe("isAllowedExternalUrl", () => {
	it("allows web pages only", () => {
		expect(isAllowedExternalUrl("https://lesefluss.app")).toBe(true);
		expect(isAllowedExternalUrl("http://example.com")).toBe(true);
		expect(isAllowedExternalUrl("mailto:a@b.c?attach=/etc/passwd")).toBe(false);
		expect(isAllowedExternalUrl("tel:+491234")).toBe(false);
	});

	it("rejects everything else", () => {
		expect(isAllowedExternalUrl("file:///etc/passwd")).toBe(false);
		expect(isAllowedExternalUrl("javascript:alert(1)")).toBe(false);
		expect(isAllowedExternalUrl("lesefluss://auth-callback")).toBe(false);
		expect(isAllowedExternalUrl("ftp://host")).toBe(false);
		expect(isAllowedExternalUrl("https//missing-colon")).toBe(false);
	});
});
