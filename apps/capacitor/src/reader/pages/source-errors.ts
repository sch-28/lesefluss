import type { ByteSource } from "@/services/originals/paths";

/**
 * pdf.js names every failed read FILE_READ_FAILED, which reads as this
 * device's fault; `cause` gives back the user's storage's own error instead,
 * when the last read failed with one.
 */
export function watchSourceErrors(bytes: ByteSource) {
	let lastSourceError: Error | null = null;
	const watched: ByteSource = {
		size: bytes.size,
		read: (offset, length, signal) =>
			bytes.read(offset, length, signal).then(
				(chunk) => {
					lastSourceError = null;
					return chunk;
				},
				(err: unknown) => {
					if (err instanceof Error && err.message.startsWith("SOURCE_")) lastSourceError = err;
					throw err;
				},
			),
	};
	const cause = (err: unknown): unknown =>
		err instanceof Error && err.message === "FILE_READ_FAILED" && lastSourceError
			? lastSourceError
			: err;
	return { bytes: watched, cause };
}
