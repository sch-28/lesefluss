import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";
import type { SeriesEntry } from "../series-nav";

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => vi.fn(),
	useRouter: () => ({ history: { canGoBack: () => true, back: vi.fn() } }),
}));
vi.mock("../../../components/app-shell/page-header", () => ({
	PageHeader: ({ title, right }: { title: string; right: React.ReactNode }) => (
		<header>
			<h1>{title}</h1>
			{right}
		</header>
	),
}));
vi.mock("../../../components/selection-popover", () => ({
	default: ({ trigger }: { trigger: React.ReactNode }) => trigger,
}));

function entry(over: Partial<SeriesEntry> & Pick<SeriesEntry, "id" | "name">): SeriesEntry {
	return {
		kind: "book",
		author: null,
		count: 1,
		started: 0,
		finished: 0,
		lastRead: null,
		coverBookIds: [],
		coverImage: null,
		...over,
	};
}

vi.mock("../use-series-nav", () => ({
	useSeriesEntries: () => ({
		entries: [
			entry({ id: "dune", name: "Dune" }),
			entry({ id: "earth", name: "Earthsea" }),
			entry({ id: "mist", name: "Mistborn" }),
			entry({ kind: "serial", id: "worm", name: "Worm" }),
			entry({ kind: "serial", id: "wn", name: "Wandering Inn" }),
		],
		covers: new Map(),
		isPending: false,
	}),
	useOpenSeries: () => vi.fn(),
}));

const { default: AllSeriesPage } = await import("../all-series-page");

let view: Rendered | undefined;
afterEach(() => view?.unmount());

describe("AllSeriesPage", () => {
	it("gives each kind's count once, in its section header, with no summary line above", async () => {
		view = await render(<AllSeriesPage />);
		const headerCounts = [...view.container.querySelectorAll("section")].map((s) =>
			s.querySelector("header")?.textContent?.trim(),
		);
		expect(headerCounts).toEqual(["Book series3", "Serials2"]);
		expect(view.text()).not.toMatch(/\d+ book series|\d+ serials?\b/);
	});
});
