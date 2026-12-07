import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../test/render";

const state = vi.hoisted(() => ({ settings: {} as object | undefined, isEinkMode: false }));
vi.mock("@/services/db/hooks", () => ({
	queryHooks: { useSettings: () => ({ data: state.settings }) },
}));
vi.mock("@/contexts/theme-context", () => ({ useTheme: () => ({ isEinkMode: state.isEinkMode }) }));

const { setPageLayout, usePageLayout } = await import("../page-layout");

function Layout({ bookId }: { bookId: string }) {
	return <span data-layout={usePageLayout(bookId)} />;
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	state.settings = {};
	state.isEinkMode = false;
	localStorage.clear();
});

const layoutOf = async (bookId: string) => {
	view?.unmount();
	view = await render(<Layout bookId={bookId} />);
	return view.container.querySelector("[data-layout]")?.getAttribute("data-layout");
};

describe("usePageLayout", () => {
	it("follows the text setting, single pages on e-ink, and a book's own pick over all of them", async () => {
		state.settings = { paginationStyle: "scroll" };
		expect(await layoutOf("a")).toBe("scroll");
		state.settings = { paginationStyle: "page" };
		expect(await layoutOf("a")).toBe("single");
		state.settings = { paginationStyle: "scroll" };
		state.isEinkMode = true;
		expect(await layoutOf("a")).toBe("single");
		setPageLayout("a", "double");
		expect(await layoutOf("a")).toBe("double");
	});
});
