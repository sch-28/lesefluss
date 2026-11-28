import type { KeyObject } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import { fileDigest, fileDigestSync, isDigestSigned } from "../../scripts/update-signing.mjs";
import { E_UPDATE_SIGNATURE, type UpdateCheckResult } from "../shared/ipc-contract";
import { RELEASES_REPO } from "./update-key";
import { signatureUrl } from "./update-signature";

/** How this copy was installed, which decides how it updates; null: it does not. */
export type InstallKind = "appimage" | "nsis" | "deb" | null;

export function installKind(opts: {
	isPackaged: boolean;
	platform: NodeJS.Platform;
	appImage: string | undefined;
	packageType: string | null;
}): InstallKind {
	if (!opts.isPackaged) return null;
	if (opts.platform === "win32") return "nsis";
	if (opts.platform !== "linux") return null;
	// APPIMAGE is inherited by every child of any AppImage (a terminal shipped as one), so a
	// deb started from such a shell must not be taken for an AppImage; the AppImage itself
	// carries no package-type.
	if (opts.packageType === "deb") return "deb";
	return opts.appImage ? "appimage" : null;
}

export type UpdateEngine = {
	/** The newer version the feed offers, or null. */
	check(): Promise<string | null>;
	/** Downloads the offered version; the downloaded files. */
	download(): Promise<string[]>;
	/** The file install() would put in place, or null when nothing is downloaded. */
	installerPath(): string | null;
	/** Quits, installs the downloaded files and starts the new version. */
	install(): void;
};

export type UpdaterDeps = {
	kind: InstallKind;
	engine: UpdateEngine;
	publicKey: KeyObject | null;
	/** The .sig file's text, or null when the release has none. */
	fetchSignature(url: string): Promise<string | null>;
};

export type Updater = {
	check(): Promise<UpdateCheckResult>;
	download(): Promise<void>;
	install(): void;
};

export function releasePageUrl(version: string): string {
	return `https://github.com/${RELEASES_REPO}/releases/tag/v${version}`;
}

function signatureError(reason: string): Error {
	return new Error(`${E_UPDATE_SIGNATURE}: ${reason}`);
}

type Verified = { version: string; file: string | null; signature: string | null };

export function createUpdater(deps: UpdaterDeps): Updater {
	let offered: string | null = null;
	let verified: Verified | null = null;
	let downloading: Promise<void> | null = null;

	async function verifyAppImage(file: string, version: string): Promise<string> {
		if (!deps.publicKey) throw signatureError("no update key is set up");
		let signature: string | null;
		try {
			signature = await deps.fetchSignature(
				signatureUrl(RELEASES_REPO, version, path.basename(file)),
			);
		} catch (err) {
			throw signatureError(`signature unreachable (${String(err)})`);
		}
		if (signature === null) throw signatureError("the release has no signature");
		if (!isDigestSigned(version, await fileDigest(file), signature, deps.publicKey)) {
			throw signatureError("the signature does not match");
		}
		return signature;
	}

	async function downloadOffered(version: string): Promise<void> {
		verified = null;
		const files = await deps.engine.download();
		if (deps.kind !== "appimage") {
			verified = { version, file: null, signature: null };
			return;
		}
		try {
			const appImage = files.find((file) => file.endsWith(".AppImage"));
			if (!appImage) throw signatureError("the download has no AppImage");
			verified = { version, file: appImage, signature: await verifyAppImage(appImage, version) };
		} catch (err) {
			await Promise.all(files.map((file) => rm(file, { force: true }).catch(() => {})));
			throw err;
		}
	}

	// The file is checked again right before it is installed: whatever happened on disk
	// since the download, only the bytes that carry the signature are put in place.
	function assertStillVerified(v: Verified): void {
		const file = deps.engine.installerPath();
		if (!file || file !== v.file || !v.signature || !deps.publicKey) {
			throw signatureError("the downloaded file is not the one that was verified");
		}
		if (!isDigestSigned(v.version, fileDigestSync(file), v.signature, deps.publicKey)) {
			throw signatureError("the downloaded file changed after it was verified");
		}
	}

	return {
		async check() {
			if (!deps.kind) return null;
			if (downloading && offered) return { version: offered, action: "install" };
			try {
				const version = await deps.engine.check();
				if (!version) return null;
				if (deps.kind === "deb")
					return { version, action: "download", url: releasePageUrl(version) };
				if (version !== offered) verified = null;
				offered = version;
				return { version, action: "install" };
			} catch (err) {
				// Offline, or no feed yet: the app shows nothing.
				console.warn("[updater] check failed:", err);
				return null;
			}
		},
		download() {
			const version = offered;
			if (!version) return Promise.reject(new Error("update: nothing was offered to download"));
			downloading ??= downloadOffered(version).finally(() => {
				downloading = null;
			});
			return downloading;
		},
		install() {
			const v = verified;
			if (downloading || !offered || v?.version !== offered) {
				throw new Error("update: refusing to install an update that was not verified");
			}
			if (deps.kind === "appimage") assertStillVerified(v);
			deps.engine.install();
		},
	};
}
