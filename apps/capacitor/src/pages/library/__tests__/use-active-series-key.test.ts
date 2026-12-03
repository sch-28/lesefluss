import { beforeEach, describe, expect, it, vi } from "vitest";

let location: { pathname: string; search: Record<string, string> };

vi.mock("@tanstack/react-router", () => ({
	useLocation: () => location,
	useNavigate: () => vi.fn(),
}));
vi.mock("../../../services/db/hooks", () => ({ queryHooks: {} }));

import { useActiveSeriesKey } from "../use-series-nav";

const activeKey = (pathname: string, search: Record<string, string> = {}) => {
	location = { pathname, search };
	// The hook reads only the (mocked) location, so it runs outside a render.
	return useActiveSeriesKey();
};

describe("useActiveSeriesKey", () => {
	beforeEach(() => {
		location = { pathname: "/tabs/library", search: {} };
	});

	it("names a series collection's row on its own page", () => {
		expect(activeKey("/tabs/library/collections/c1")).toBe("book:c1");
		expect(activeKey("/tabs/library/collections/c1/edit")).toBe("book:c1");
	});

	it("names it on the library shown as that collection", () => {
		expect(activeKey("/tabs/library", { collection: "c1" })).toBe("book:c1");
	});

	it("names a serial, All series, and nothing elsewhere", () => {
		expect(activeKey("/tabs/library/series/s%201")).toBe("serial:s 1");
		expect(activeKey("/tabs/library/all-series")).toBe("all");
		expect(activeKey("/tabs/library/collections/new")).toBeUndefined();
		expect(activeKey("/tabs/settings")).toBeUndefined();
	});
});
