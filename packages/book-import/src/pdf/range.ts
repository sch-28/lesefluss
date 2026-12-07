import type { PdfDataRangeTransportLike, PdfjsModuleLike } from "../types";
import { PDF_MAX_RANGE_BYTES } from "./settings";

/** Random access to a file's bytes, so pdf.js reads only the ranges it needs. */
export type PdfByteSource = {
	readonly size: number;
	read(offset: number, length: number): Promise<Uint8Array>;
};

export type RangeHooks = {
	onRead(bytes: number): void;
	onFail(code: "PDF_DAMAGED_TOO_LARGE" | "FILE_READ_FAILED"): void;
};

export function createRangeTransport(
	pdfjs: PdfjsModuleLike,
	source: PdfByteSource,
	hooks: RangeHooks,
): PdfDataRangeTransportLike {
	const Base = pdfjs.PDFDataRangeTransport;
	if (!Base) throw new Error("PDF_RANGE_UNSUPPORTED");

	class ByteSourceTransport extends Base {
		#aborted = false;

		override requestDataRange(begin: number, end: number): void {
			const length = end - begin;
			if (length > PDF_MAX_RANGE_BYTES) {
				hooks.onFail("PDF_DAMAGED_TOO_LARGE");
				return;
			}
			source.read(begin, length).then(
				(chunk) => {
					if (this.#aborted) return;
					hooks.onRead(chunk.byteLength);
					this.onDataRange(begin, chunk);
				},
				() => {
					if (!this.#aborted) hooks.onFail("FILE_READ_FAILED");
				},
			);
		}

		override abort(): void {
			this.#aborted = true;
		}
	}

	return new ByteSourceTransport(source.size, null);
}
