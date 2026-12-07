import { alignTexts } from "@lesefluss/core";
import type { AlignRequest, AlignResponse } from "./align-off-thread";

self.onmessage = (event: MessageEvent<AlignRequest>) => {
	let response: AlignResponse;
	try {
		response = { result: alignTexts(event.data.a, event.data.b) };
	} catch (err) {
		response = { error: err instanceof Error ? err.message : String(err) };
	}
	self.postMessage(response);
};
