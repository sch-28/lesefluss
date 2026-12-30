import { createFakeAmbienceEngine, isFakeAmbienceRequested } from "@/test-hooks/ambience";
import { createAmbienceController } from "./controller";

/** The app's one ambience: it plays under every reader and outlives a remount of one. */
export const ambience = createAmbienceController(async () => {
	if (import.meta.env.DEV && isFakeAmbienceRequested()) return createFakeAmbienceEngine;
	return (await import("./engine")).createBrowserEngine;
});
