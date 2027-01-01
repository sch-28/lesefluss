import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenLibraryBusyError, type OpenLibraryMatch } from "@/services/open-library/client";
import { click, flush, type Rendered, render } from "@/test/render";

const { search, description, cover, prepare } = vi.hoisted(() => ({
	search: vi.fn<(query: string) => Promise<OpenLibraryMatch[]>>(),
	description: vi.fn<(id: string) => Promise<string | null>>(),
	cover: vi.fn<(id: number, size: string) => Promise<Blob | null>>(),
	prepare: vi.fn(),
}));
vi.mock("@/services/open-library/client", async (importOriginal) => ({
	...(await importOriginal<object>()),
	searchOpenLibrary: search,
	fetchOpenLibraryDescription: description,
	fetchOpenLibraryCover: cover,
}));
vi.mock("@/services/covers/collection-cover-image", () => ({ prepareBookCoverImage: prepare }));

const { FindDetails } = await import("../find-details-dialog");

const DUNE: OpenLibraryMatch = {
	workId: "OL1W",
	title: "Dune",
	authors: ["Frank Herbert"],
	year: 1965,
	coverId: 7,
	edition: null,
};
const onApply = vi.fn();
let view: Rendered | undefined;

const button = (name: string) => {
	const found = [...document.body.querySelectorAll("button")].find((b) =>
		(b.getAttribute("aria-label") ?? b.textContent ?? "").trim().startsWith(name),
	);
	if (!found) throw new Error(`no button ${name}`);
	return found;
};
const box = (field: string) =>
	document.body.querySelector<HTMLInputElement>(`[aria-label="Use this ${field}"]`);
const settle = async () => {
	for (let i = 0; i < 10; i++) await flush();
};

async function open(own: Partial<Parameters<typeof FindDetails>[0]["own"]> = {}) {
	view = await render(
		<QueryClientProvider client={new QueryClient()}>
			<FindDetails
				own={{
					title: "dune_(retail).epub",
					author: null,
					description: null,
					hasCover: false,
					...own,
				}}
				cover={null}
				onApply={onApply}
			/>
		</QueryClientProvider>,
	);
	expect(search, "nothing is asked before the tap").not.toHaveBeenCalled();
	await click(button("Find details"));
	await settle();
}

beforeEach(() => {
	search.mockResolvedValue([DUNE]);
	description.mockResolvedValue("Sand and **spice**.");
	cover.mockResolvedValue(new Blob(["x"]));
	prepare.mockResolvedValue({ ok: true, image: "data:image/webp;base64,AA==" });
});
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.resetAllMocks();
});

describe("Find details", () => {
	it("searches for the cleaned title and puts everything the book lacks into the form at once", async () => {
		await open();
		expect(search.mock.calls[0][0]).toBe("dune");
		await click(button("Dune"));
		await settle();
		for (const field of ["title", "author", "cover", "description"])
			expect(box(field)?.checked, field).toBe(true);
		await click(button("Use selected"));
		await settle();
		expect(onApply.mock.calls).toEqual([
			[
				{
					title: "Dune",
					author: "Frank Herbert",
					description: "Sand and spice.",
					cover: "data:image/webp;base64,AA==",
				},
			],
		]);
		expect(cover).toHaveBeenLastCalledWith(7, "L", expect.anything());
	});

	it("waits for the description before it can be used", async () => {
		let arrive = (_: string) => {};
		description.mockReturnValue(
			new Promise((resolve) => {
				arrive = resolve;
			}),
		);
		await open();
		await click(button("Dune"));
		await settle();
		expect(button("Use selected").disabled).toBe(true);
		arrive("Sand.");
		await settle();
		expect(button("Use selected").disabled).toBe(false);
		expect(box("description")?.checked).toBe(true);
	});

	it("says so when offline", async () => {
		vi.stubGlobal("navigator", { onLine: false });
		try {
			search.mockRejectedValue(new TypeError("Failed to fetch"));
			await open();
			expect(document.body.textContent).toContain("You are offline");
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("ticks nothing the book already has, and waits for a tick", async () => {
		await open({ title: "Dune Messiah", author: "F. H.", description: "Mine", hasCover: true });
		await click(button("Dune"));
		await settle();
		expect(button("Use selected").disabled).toBe(true);
		await act(async () => box("author")?.click());
		await click(button("Use selected"));
		await settle();
		expect(onApply.mock.calls).toEqual([[{ author: "Frank Herbert" }]]);
		expect(prepare).not.toHaveBeenCalled();
	});

	it("keeps the dialog and the form as they are when the cover fails", async () => {
		await open();
		await click(button("Dune"));
		await settle();
		cover.mockRejectedValue(new Error("offline"));
		await click(button("Use selected"));
		await settle();
		expect(onApply).not.toHaveBeenCalled();
		expect(document.body.querySelector("[role=alert]")?.textContent).toContain("cover");
		await act(async () => box("cover")?.click());
		await click(button("Use selected"));
		await settle();
		expect(onApply).toHaveBeenCalledOnce();
	});

	it("tries the title alone when title and author find nothing", async () => {
		search.mockResolvedValueOnce([]);
		await open({ title: "Dune", author: "Wrong Name" });
		expect(search.mock.calls.map(([query]) => query)).toEqual(["Dune Wrong Name", "Dune"]);
		expect(button("Dune")).toBeDefined();
	});

	it("says what went wrong, and that there is no match", async () => {
		search.mockRejectedValueOnce(new OpenLibraryBusyError());
		await open();
		expect(document.body.textContent).toContain("Open Library is busy");
		search.mockResolvedValue([]);
		await click(button("Search"));
		await settle();
		expect(document.body.textContent).toContain("No match");
	});
});
