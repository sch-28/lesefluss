import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { startBlobSweeper } from "./lib/blobs/sweep";
import { forwardWithClientAddress } from "./lib/client-address";
import { initServerErrorTracking } from "./lib/error-tracking-server";
import { startPushDrainer } from "./lib/push/drain";

initServerErrorTracking();
startPushDrainer();
startBlobSweeper();

export default createServerEntry({
	fetch: forwardWithClientAddress((request) => handler.fetch(request)),
});
