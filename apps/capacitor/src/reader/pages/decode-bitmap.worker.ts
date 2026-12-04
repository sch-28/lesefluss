import type { DecodeRequest, DecodeResponse } from "./decode-bitmap";

self.onmessage = async ({ data }: MessageEvent<DecodeRequest>) => {
	try {
		const { blob, options, crop } = data;
		const bitmap = await (crop
			? createImageBitmap(blob, crop.x, crop.y, crop.width, crop.height, options)
			: createImageBitmap(blob, options));
		const response: DecodeResponse = { id: data.id, bitmap };
		self.postMessage(response, { transfer: [bitmap] });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const response: DecodeResponse = { id: data.id, error: message };
		self.postMessage(response);
	}
};
