import { tokenizerVersionOf } from "@lesefluss/core";
import { buildPageMap, wordsOf } from "./build";
import type { PageMapRequest, PageMapResponse } from "./off-thread";

self.onmessage = (event: MessageEvent<PageMapRequest>) => {
	let response: PageMapResponse;
	try {
		const { content, tokenizerVersion, leads } = event.data;
		const version = tokenizerVersionOf(tokenizerVersion);
		response = { map: buildPageMap(wordsOf(content, version), leads, version) };
	} catch (err) {
		response = { error: err instanceof Error ? err.message : String(err) };
	}
	self.postMessage(response);
};
