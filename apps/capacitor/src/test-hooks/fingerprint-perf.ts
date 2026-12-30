import { opdsSource } from "../services/connectors/opds-source";
import { fingerprintRemoteFile } from "../services/connectors/remote-file";
import type { StorageFile } from "../services/connectors/storage-source";

type PerfFingerprint = (options: {
	catalogUrl: string;
	paths: string[];
	/** The background queue reads two files at once. */
	atOnce?: number;
	/** false measures the JS ranged read, as before LESE-425. */
	nativeHash?: boolean;
}) => Promise<{ digests: Record<string, string>; ms: number }>;

/**
 * Fingerprints files of a plain-http catalog the way the background queue does,
 * for scripts/perf-fingerprint: the queue itself needs storage books in the library.
 */
export function exposeFingerprintPerf(): void {
	const run: PerfFingerprint = async ({ catalogUrl, paths, atOnce = 2, nativeHash = true }) => {
		const { hashFile, ...jsOnly } = opdsSource("perf-fingerprint", {
			kind: "opds",
			catalogUrl,
			username: "",
			password: "",
			plainHttpConfirmed: true,
		});
		const source = nativeHash ? { ...jsOnly, hashFile } : jsOnly;
		const digests: Record<string, string> = {};
		const left = [...paths];
		const start = performance.now();
		const worker = async () => {
			for (let path = left.shift(); path; path = left.shift()) {
				const href = new URL(path, catalogUrl).href;
				const file: StorageFile = {
					kind: "file",
					key: path,
					name: path,
					size: null,
					sourcePath: path,
					href,
				};
				digests[path] = (await fingerprintRemoteFile(source, file)).sha256;
			}
		};
		await Promise.all(Array.from({ length: atOnce }, worker));
		return { digests, ms: performance.now() - start };
	};
	(
		window as unknown as { __lesefluss_perf_fingerprint?: PerfFingerprint }
	).__lesefluss_perf_fingerprint = run;
}
