import { consumeBackPress } from "@lesefluss/ui/overlay-back";
import {
	createBrowserHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
	useBlocker,
} from "@tanstack/react-router";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { click, flush, type Rendered, render } from "../../../test/render";

const commitStagedImport = vi.fn(
	async (staged: { payload: { title: string } }, _patch: unknown, _series?: unknown) =>
		makeBook({ title: staged.payload.title }),
);
let suggestion: { collectionId: string; name: string; index: number } | null = null;

vi.mock("../../../services/book-import", () => ({
	commitStagedImport: (staged: { payload: { title: string } }, patch: unknown, series?: unknown) =>
		commitStagedImport(staged, patch, series),
}));
vi.mock("../../../services/book-upgrade", () => ({
	findUpgradeTarget: async () => null,
	upgradeFromReimport: vi.fn(),
}));
let copyOf: ReturnType<typeof makeBook> | null = null;
vi.mock("../../../services/book-import/page-book-link", async (importOriginal) => ({
	...(await importOriginal<object>()),
	findCopyForImport: async () => copyOf,
}));
vi.mock("../../../services/sync", () => ({ scheduleSyncPush: () => {} }));
vi.mock("../../../components/toast", () => ({ toast: { success: () => {}, error: () => {} } }));
vi.mock("../../../contexts/sync-context", () => ({ useSyncContext: () => ({ isLoggedIn: true }) }));
vi.mock("../../../services/catalog/client", () => ({ proxyImageUrl: (url: string) => url }));
vi.mock("../use-book-series", () => ({ useAuthorSeriesSuggestion: () => suggestion }));
const setBookCustomCover = vi.hoisted(() =>
	vi.fn(async (_id: string, _image: string | null) => {}),
);
vi.mock("../../../services/db/queries/covers", async (importOriginal) => ({
	...(await importOriginal<object>()),
	setBookCustomCover,
}));
const PICKED = "data:image/webp;base64,UklGRhAAAABXRUJQVlA4IA==";
vi.mock("../../../services/covers/collection-cover-image", async (importOriginal) => ({
	...(await importOriginal<object>()),
	prepareBookCoverImage: async () => ({ ok: true, image: PICKED }),
}));

vi.mock("../find-details-dialog", () => ({
	FindDetails: ({ onApply }: { onApply: (details: object) => void }) => (
		<button
			type="button"
			onClick={() => onApply({ title: "Found title", description: "Found text", cover: PICKED })}
		>
			Apply found
		</button>
	),
}));

const { ImportStagingProvider, useImportStaging } = await import(
	"../../../contexts/import-staging-context"
);
const { default: BookImportPage } = await import("../book-import-page");

type Stage = ReturnType<typeof useImportStaging>["stage"];
let stage: Stage;
function StageProbe() {
	stage = useImportStaging().stage;
	return null;
}

const staged = (title: string, cleanup = vi.fn()) => ({
	payload: { title, content: "words", fileFormat: "epub" as const },
	extras: {},
	cleanup,
});

let isEditing = false;
function UnsavedEdit() {
	useBlocker({ shouldBlockFn: () => isEditing });
	return <p>Editing</p>;
}

let rendered: Rendered;
let router: ReturnType<typeof makeRouter>;

function makeRouter() {
	const root = createRootRoute({
		component: () => (
			<ImportStagingProvider>
				<StageProbe />
				<Outlet />
			</ImportStagingProvider>
		),
	});
	const library = createRoute({
		getParentRoute: () => root,
		path: "/tabs/library",
		component: () => <p>Library</p>,
	});
	const importPage = createRoute({
		getParentRoute: () => root,
		path: "/tabs/library/import",
		component: BookImportPage,
	});
	const edit = createRoute({
		getParentRoute: () => root,
		path: "/tabs/stats",
		component: UnsavedEdit,
	});
	window.history.replaceState(null, "", "/tabs/library");
	return createRouter({
		routeTree: root.addChildren([library, importPage, edit]),
		history: createBrowserHistory(),
	});
}

const body = () => document.body.textContent ?? "";
const button = (name: string) => {
	const found = [...document.body.querySelectorAll("button")].find(
		(b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === name,
	);
	if (!found) throw new Error(`No button named ${name}`);
	return found;
};
const path = () => router.state.location.pathname;
const titleValue = () => (document.getElementById("book-title") as HTMLInputElement).value;

/** popstate settles a tick after history.back(). */
async function settle() {
	await flush();
	await flush();
}

beforeEach(async () => {
	commitStagedImport.mockClear();
	suggestion = null;
	copyOf = null;
	isEditing = false;
	router = makeRouter();
	rendered = await render(<RouterProvider router={router} />);
	await flush();
});

afterEach(() => rendered.unmount());

describe("BookImportPage", () => {
	it("opens for a staged import and walks the queue: cancel, Android back, then leaves", async () => {
		const first = staged("Red Rising");
		const second = staged("Golden Son");
		await act(async () => {
			stage(first);
			stage(second);
		});
		await settle();

		expect(path()).toBe("/tabs/library/import");
		expect(body()).toContain("1 of 2");
		expect(titleValue()).toBe("Red Rising");

		await click(button("Cancel import"));
		expect(first.cleanup).toHaveBeenCalledOnce();
		expect(body()).toContain("2 of 2");
		expect(titleValue()).toBe("Golden Son");

		await act(async () => {
			expect(consumeBackPress()).toBe(true);
		});
		await settle();
		expect(second.cleanup).toHaveBeenCalledOnce();
		expect(path()).toBe("/tabs/library");
		expect(commitStagedImport).not.toHaveBeenCalled();
	});

	it("adds the book with the reader's edits and returns", async () => {
		const entry = staged("Red Rising");
		await act(async () => stage(entry));
		await settle();

		await click(button("Add to library"));
		await settle();
		expect(commitStagedImport).toHaveBeenCalledWith(
			entry,
			expect.objectContaining({ title: "Red Rising" }),
			undefined,
		);
		expect(entry.cleanup).toHaveBeenCalledOnce();
		expect(path()).toBe("/tabs/library");
	});

	it("starts the description from the file's own blurb, so Add keeps it (LESE-427)", async () => {
		const entry = staged("Thor");
		Object.assign(entry.payload, { description: "Collects Ultimate Comics Thor #1-4" });
		await act(async () => stage(entry));
		await settle();

		await click(button("Add to library"));
		await settle();
		expect(commitStagedImport).toHaveBeenCalledWith(
			entry,
			expect.objectContaining({ description: "Collects Ultimate Comics Thor #1-4" }),
			undefined,
		);
	});

	it("stores a cover picked on the confirm as the new book's own cover (L-17)", async () => {
		setBookCustomCover.mockClear();
		const entry = staged("Red Rising");
		await act(async () => stage(entry));
		await settle();

		const input = document.querySelector<HTMLInputElement>('[data-testid="book-cover-file"]');
		if (!input) throw new Error("No cover file input");
		Object.defineProperty(input, "files", {
			value: [new File(["x"], "cover.png", { type: "image/png" })],
			configurable: true,
		});
		await act(async () => {
			input.dispatchEvent(new Event("change", { bubbles: true }));
		});
		await flush();
		expect(document.querySelector(`img[src="${PICKED}"]`)).not.toBeNull();

		await click(button("Add to library"));
		await settle();
		const added = await commitStagedImport.mock.results[0]?.value;
		expect(setBookCustomCover).toHaveBeenCalledWith(added.id, PICKED);
	});

	it("imports with the found details the reader took (LESE-133)", async () => {
		await act(async () => stage(staged("Raw_title")));
		await settle();
		await click(button("Apply found"));
		expect(document.querySelector(`img[src="${PICKED}"]`)).not.toBeNull();
		expect(commitStagedImport).not.toHaveBeenCalled();
		await click(button("Add to library"));
		await settle();
		expect(commitStagedImport.mock.calls[0][1]).toMatchObject({
			title: "Found title",
			description: "Found text",
		});
		const added = await commitStagedImport.mock.results[0]?.value;
		expect(setBookCustomCover).toHaveBeenCalledWith(added.id, PICKED);
	});

	it("drops what is staged when the reader navigates elsewhere", async () => {
		const entry = staged("Red Rising");
		await act(async () => stage(entry));
		await settle();

		await act(async () => router.navigate({ to: "/tabs/library" }));
		await settle();
		expect(entry.cleanup).toHaveBeenCalledOnce();
		expect(path()).toBe("/tabs/library");
	});

	it("still opens a staged import once a page with unsaved edits is left", async () => {
		await act(async () => router.navigate({ to: "/tabs/stats" }));
		await settle();
		isEditing = true;
		await act(async () => stage(staged("Red Rising")));
		await settle();
		expect(path()).toBe("/tabs/stats");

		isEditing = false;
		await act(async () => router.navigate({ to: "/tabs/library" }));
		await settle();
		expect(path()).toBe("/tabs/library/import");
		expect(titleValue()).toBe("Red Rising");
	});

	it("offers the author's series with its next number, and adds the book to it", async () => {
		suggestion = { collectionId: "red", name: "Red Rising", index: 3 };
		const entry = staged("Morning Star");
		await act(async () => stage(entry));
		await settle();

		expect(body()).toContain("More by this author are in Red Rising");
		await click(button("Add as #3"));
		expect(body()).not.toContain("More by this author");
		await click(button("Add to library"));
		await settle();
		expect(commitStagedImport).toHaveBeenCalledWith(entry, expect.anything(), {
			kind: "collection",
			collectionId: "red",
			index: 3,
		});
	});

	it("warns with an icon when the picked file is already in the library, and still adds it (LESE-310)", async () => {
		copyOf = makeBook({ title: "text30", fileFormat: "pdf" });
		const entry = staged("text30");
		await act(async () => stage(entry));
		await settle();
		const notice = document.body.querySelector("[data-testid=import-copy-notice]");
		expect(notice?.getAttribute("role")).toBe("status");
		expect(notice?.textContent).toContain('Already in your library as "text30"');
		expect(notice?.querySelector("svg")).not.toBeNull();
		await click(button("Add to library"));
		await settle();
		expect(commitStagedImport).toHaveBeenCalledOnce();
	});
});
