import { afterAll, afterEach, vi } from "vitest";
import { disposeReleasedNow } from "../reader/grace-registry";

afterEach(() => {
	// Reset module mocks (vi.mock factories) and restore spies between tests.
	vi.restoreAllMocks();
	vi.useRealTimers();
});

// A reader session released by the file's last test is disposed after a grace period, which
// would otherwise fire once the file's window is gone: "window is not defined" (LESE-336).
afterAll(disposeReleasedNow);
