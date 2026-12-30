// @vitest-environment node
import { describe, expect, test, vi } from "vitest";
import { requireAuth } from "~/lib/session-middleware";
import { Route as ShareRoute } from "~/routes/api/social/highlight-share";
import { Route as SharesRoute } from "~/routes/api/social/highlight-shares";
import { Route as UnshareRoute } from "~/routes/api/social/highlight-unshare";

vi.mock("~/lib/session-middleware", () => ({ requireAuth: { name: "requireAuth" } }));
vi.mock("~/lib/cors-middleware", () => ({ cors: {} }));
vi.mock("~/db", () => ({ db: {} }));

const middlewareOf = (route: unknown) =>
	(route as { options: { server: { middleware: unknown[] } } }).options.server.middleware;

describe("profile highlight routes", () => {
	test.each([
		["highlight-share", ShareRoute],
		["highlight-unshare", UnshareRoute],
		["highlight-shares", SharesRoute],
	])("%s runs behind the session check, so a signed-out caller gets 401", (_, route) => {
		expect(middlewareOf(route)).toContain(requireAuth);
	});
});
