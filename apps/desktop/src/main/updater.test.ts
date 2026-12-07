import { createHash, generateKeyPairSync, type KeyObject } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signDigest } from "../../scripts/update-signing.mjs";
import { createUpdater, installKind, type UpdaterDeps } from "./updater";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function sha512(bytes: Buffer): Buffer {
	return createHash("sha512").update(bytes).digest();
}

function setup(opts: {
	kind?: UpdaterDeps["kind"];
	signature?: "valid" | "wrong" | "older" | "none" | "unreachable";
	hasKey?: boolean;
	offered?: string | null;
	files?: (file: string) => string[];
}) {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	const other = generateKeyPairSync("ed25519");
	const dir = mkdtempSync(path.join(tmpdir(), "lesefluss-updater-"));
	dirs.push(dir);
	const file = path.join(dir, "Lesefluss-3.2.0-x86_64.AppImage");
	const bytes = Buffer.from("new AppImage");
	writeFileSync(file, bytes);
	const feed = { version: opts.offered === undefined ? "3.2.0" : opts.offered };
	const signatures = {
		valid: signDigest("3.2.0", sha512(bytes), privateKey),
		wrong: signDigest("3.2.0", sha512(bytes), other.privateKey),
		older: signDigest("3.1.0", sha512(bytes), privateKey),
	};
	const install = vi.fn();
	const fetchSignature = vi.fn(async (_url: string) => {
		const kind = opts.signature ?? "valid";
		if (kind === "none") return null;
		if (kind === "unreachable") throw new Error("ECONNRESET");
		return signatures[kind];
	});
	const engine = {
		check: vi.fn(async () => feed.version),
		download: vi.fn(async () => (opts.files ? opts.files(file) : [file])),
		installerPath: vi.fn((): string | null => file),
		install,
	};
	const updater = createUpdater({
		kind: opts.kind === undefined ? "appimage" : opts.kind,
		engine,
		publicKey: opts.hasKey === false ? null : (publicKey as KeyObject),
		fetchSignature,
	});
	return { updater, install, fetchSignature, file, feed, engine };
}

describe("installKind", () => {
	const base = { isPackaged: true, appImage: undefined, packageType: null };

	it("updates an AppImage and a Windows install in place, a deb from its release page", () => {
		expect(
			installKind({ ...base, platform: "linux", appImage: "/home/u/Lesefluss.AppImage" }),
		).toBe("appimage");
		expect(installKind({ ...base, platform: "win32" })).toBe("nsis");
		expect(installKind({ ...base, platform: "linux", packageType: "deb" })).toBe("deb");
	});

	it("keeps a deb a deb when it was started from another AppImage's shell", () => {
		expect(
			installKind({
				...base,
				platform: "linux",
				packageType: "deb",
				appImage: "/home/u/Terminal.AppImage",
			}),
		).toBe("deb");
	});

	it("never updates a dev run or a Linux copy it cannot tell", () => {
		expect(installKind({ ...base, isPackaged: false, platform: "win32" })).toBeNull();
		expect(installKind({ ...base, platform: "linux" })).toBeNull();
		expect(installKind({ ...base, platform: "linux", packageType: "rpm" })).toBeNull();
		expect(installKind({ ...base, platform: "darwin" })).toBeNull();
	});
});

describe("createUpdater", () => {
	it("installs an AppImage whose signature matches the baked key", async () => {
		const { updater, install, fetchSignature } = setup({});
		expect(await updater.check()).toEqual({ version: "3.2.0", action: "install" });
		await updater.download();
		expect(fetchSignature).toHaveBeenCalledWith(
			"https://github.com/sch-28/lesefluss/releases/download/v3.2.0/Lesefluss-3.2.0-x86_64.AppImage.sig",
		);
		updater.install();
		expect(install).toHaveBeenCalledOnce();
	});

	for (const [signature, reason] of [
		["wrong", /does not match/],
		["none", /no signature/],
		["unreachable", /unreachable/],
	] as const) {
		it(`refuses and deletes the AppImage when the signature is ${signature}`, async () => {
			const { updater, install, file } = setup({ signature });
			await updater.check();
			const error = await updater.download().catch((err: Error) => err);
			expect(String(error)).toMatch(/E_UPDATE_SIGNATURE/);
			expect(String(error)).toMatch(reason);
			expect(existsSync(file)).toBe(false);
			expect(() => updater.install()).toThrow(/not verified/);
			expect(install).not.toHaveBeenCalled();
		});
	}

	it("refuses every AppImage update while no key is set up", async () => {
		const { updater, install, fetchSignature } = setup({ hasKey: false });
		await updater.check();
		await expect(updater.download()).rejects.toThrow(/E_UPDATE_SIGNATURE: no update key/);
		expect(fetchSignature).not.toHaveBeenCalled();
		expect(() => updater.install()).toThrow(/not verified/);
		expect(install).not.toHaveBeenCalled();
	});

	it("installs nothing before a download, and nothing when a check offers a newer version", async () => {
		const { updater, install, feed } = setup({});
		expect(() => updater.install()).toThrow(/not verified/);
		await expect(updater.download()).rejects.toThrow(/nothing was offered/);
		await updater.check();
		await updater.download();
		feed.version = "3.3.0";
		await updater.check();
		expect(() => updater.install()).toThrow(/not verified/);
		expect(install).not.toHaveBeenCalled();
	});

	it("keeps a verified download when a later check offers the same version", async () => {
		const { updater, install } = setup({});
		await updater.check();
		await updater.download();
		await updater.check();
		updater.install();
		expect(install).toHaveBeenCalledOnce();
	});

	it("refuses an older release's signature replayed for a newer version", async () => {
		const { updater, install, file } = setup({ signature: "older" });
		await updater.check();
		await expect(updater.download()).rejects.toThrow(/does not match/);
		expect(existsSync(file)).toBe(false);
		expect(install).not.toHaveBeenCalled();
	});

	it("refuses a download without an AppImage and deletes what came", async () => {
		const { updater, install, file } = setup({
			files: (f) => [`${f}.deb`, f.replace(".AppImage", ".zip")],
		});
		writeFileSync(`${file}.deb`, "x");
		await updater.check();
		await expect(updater.download()).rejects.toThrow(/has no AppImage/);
		expect(existsSync(`${file}.deb`)).toBe(false);
		expect(install).not.toHaveBeenCalled();
	});

	it("runs one download at a time and installs nothing while it runs", async () => {
		const { updater, install, engine, fetchSignature } = setup({});
		await updater.check();
		const first = updater.download();
		const second = updater.download();
		expect(second).toBe(first);
		expect(() => updater.install()).toThrow(/not verified/);
		expect(await updater.check()).toEqual({ version: "3.2.0", action: "install" });
		expect(engine.check).toHaveBeenCalledOnce();
		await first;
		expect(engine.download).toHaveBeenCalledOnce();
		expect(fetchSignature).toHaveBeenCalledOnce();
		updater.install();
		expect(install).toHaveBeenCalledOnce();
	});

	it("checks the file again at install and refuses one changed or swapped since", async () => {
		const changed = setup({});
		await changed.updater.check();
		await changed.updater.download();
		writeFileSync(changed.file, "something else");
		expect(() => changed.updater.install()).toThrow(/E_UPDATE_SIGNATURE: .*changed after/);
		expect(changed.install).not.toHaveBeenCalled();

		const swapped = setup({});
		await swapped.updater.check();
		await swapped.updater.download();
		swapped.engine.installerPath.mockReturnValue(`${swapped.file}.other`);
		expect(() => swapped.updater.install()).toThrow(/not the one that was verified/);
		swapped.engine.installerPath.mockReturnValue(null);
		expect(() => swapped.updater.install()).toThrow(/not the one that was verified/);
		expect(swapped.install).not.toHaveBeenCalled();
	});

	it("sends a deb to the release page and never downloads for it", async () => {
		const { updater, install } = setup({ kind: "deb" });
		expect(await updater.check()).toEqual({
			version: "3.2.0",
			action: "download",
			url: "https://github.com/sch-28/lesefluss/releases/tag/v3.2.0",
		});
		await expect(updater.download()).rejects.toThrow(/nothing was offered/);
		expect(() => updater.install()).toThrow(/not verified/);
		expect(install).not.toHaveBeenCalled();
	});

	it("leaves Windows to the feed's SHA-512 and fetches no signature", async () => {
		const { updater, install, fetchSignature } = setup({ kind: "nsis" });
		await updater.check();
		await updater.download();
		updater.install();
		expect(fetchSignature).not.toHaveBeenCalled();
		expect(install).toHaveBeenCalledOnce();
	});

	it("offers nothing when the feed has nothing newer, the install cannot update, or the check fails", async () => {
		expect(await setup({ offered: null }).updater.check()).toBeNull();
		expect(await setup({ kind: null }).updater.check()).toBeNull();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const failing = createUpdater({
			kind: "appimage",
			engine: {
				check: async () => {
					throw new Error("offline");
				},
				download: async () => [],
				installerPath: () => null,
				install: () => {},
			},
			publicKey: null,
			fetchSignature: async () => null,
		});
		expect(await failing.check()).toBeNull();
		warn.mockRestore();
	});
});
