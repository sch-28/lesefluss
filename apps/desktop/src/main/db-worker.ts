import { parentPort, workerData } from "node:worker_threads";
import { isDbCall } from "../shared/ipc-contract";
import { SqliteHost } from "./sqlite-host";

// The database lives in this worker, so a slow statement never stalls the window.
const host = new SqliteHost((workerData as { file: string }).file);

type Request = { id: number; call?: unknown; rollbackIfOpen?: true };

parentPort?.on("message", ({ id, call, rollbackIfOpen }: Request) => {
	try {
		if (rollbackIfOpen) {
			parentPort?.postMessage({ id, ok: true, value: host.rollbackIfOpen() });
			return;
		}
		if (!isDbCall(call)) throw new Error("db: malformed call");
		parentPort?.postMessage({ id, ok: true, value: host.call(call) });
	} catch (err) {
		const error = err instanceof Error ? err : new Error(String(err));
		parentPort?.postMessage({ id, ok: false, error: { name: error.name, message: error.message } });
	}
});
