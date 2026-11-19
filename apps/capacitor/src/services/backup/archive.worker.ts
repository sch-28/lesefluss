import { type ArchiveReply, type ArchiveRequest, createArchiveSession } from "./archive";

export type ArchiveWorkerRequest = { id: number; request: ArchiveRequest };
export type ArchiveWorkerResponse =
	| { id: number; reply: ArchiveReply; error?: undefined }
	| { id: number; reply?: undefined; error: string };

const handle = createArchiveSession();

self.onmessage = async (event: MessageEvent<ArchiveWorkerRequest>) => {
	const { id, request } = event.data;
	let response: ArchiveWorkerResponse;
	try {
		response = { id, reply: await handle(request) };
	} catch (err) {
		response = { id, error: err instanceof Error ? err.message : String(err) };
	}
	self.postMessage(response);
};
