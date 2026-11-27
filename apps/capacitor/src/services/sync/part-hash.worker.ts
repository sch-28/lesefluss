import { createSha256 } from "../originals/paths";

export type PartHashRequest = { id: number; bytes: ArrayBuffer };
export type PartHashResponse = { id: number; hex: string };

self.onmessage = (event: MessageEvent<PartHashRequest>) => {
	const hasher = createSha256();
	hasher.update(new Uint8Array(event.data.bytes));
	const response: PartHashResponse = { id: event.data.id, hex: hasher.hex() };
	self.postMessage(response);
};
