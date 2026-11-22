import { retokenizeMap } from "@lesefluss/core";
import type { RetokenizeRequest, RetokenizeResponse } from "./retokenize-off-thread";

self.onmessage = (event: MessageEvent<RetokenizeRequest>) => {
	let response: RetokenizeResponse;
	try {
		response = { result: retokenizeMap(event.data.content) };
	} catch (err) {
		response = { error: err instanceof Error ? err.message : String(err) };
	}
	self.postMessage(response);
};
