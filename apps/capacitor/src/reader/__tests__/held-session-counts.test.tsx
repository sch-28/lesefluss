import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Book } from "@/services/db/schema";
import { type Rendered, render } from "../../test/render";
import { useHeldSession } from "../shell/use-held-session";
import type { ViewKind } from "../shell/view-kind";

const io = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock("@capacitor/app", () => ({
	App: { addListener: () => Promise.resolve({ remove: () => {} }) },
}));
vi.mock("../../services/telemetry/position-counts", () => ({
	flushPositionCounts: () => io.calls.push("flush"),
	setPositionLayout: (layout: string) => io.calls.push(`layout ${layout}`),
}));
vi.mock("../shell/use-paired-device", () => ({ usePairedDevice: () => {} }));
vi.mock("../shell/reader-session", () => ({
	acquireReaderSession: (key: string) => ({
		session: {
			...(key === "text" ? { renderer: {} } : { pages: {} }),
			controller: { flush: () => {} },
			considerRow: () => {},
		},
		leave: () => io.calls.push("leave"),
	}),
}));

const book = { id: "b1", wordPosition: 0, updatedAt: 0 } as unknown as Book;

function Held({ sessionKey }: { sessionKey: string }) {
	useHeldSession(sessionKey, book, () => ({}) as ViewKind);
	return null;
}

let rendered: Rendered | undefined;
beforeEach(() => {
	io.calls.length = 0;
});
afterEach(() => {
	rendered?.unmount();
	rendered = undefined;
});

describe("the held session's position counts (LESE-315)", () => {
	it("sets the layout of the book it holds, and sends the counts once it left the session", async () => {
		rendered = await render(<Held sessionKey="pages" />);
		expect(io.calls).toEqual(["layout page-book"]);
		rendered.unmount();
		rendered = undefined;
		expect(io.calls).toEqual(["layout page-book", "leave", "flush"]);
		rendered = await render(<Held sessionKey="text" />);
		expect(io.calls.at(-1)).toBe("layout scroll");
	});

	it("sends the counts when the page is hidden or closed while the book is open", async () => {
		rendered = await render(<Held sessionKey="text" />);
		io.calls.length = 0;
		window.dispatchEvent(new Event("pagehide"));
		expect(io.calls).toEqual(["flush"]);
		rendered.unmount();
		rendered = undefined;
		io.calls.length = 0;
		window.dispatchEvent(new Event("pagehide"));
		expect(io.calls).toEqual([]);
	});
});
