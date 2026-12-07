import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { importNoticeText } from "../../components/import-progress-strip";
import { flush, type Rendered, render } from "../../test/render";

type Parse = {
	name: string;
	signal: AbortSignal;
	onProgress: (progress: number) => void;
	resolve: () => void;
	reject: (err: Error) => void;
};

const parses: Parse[] = [];
const stage = vi.fn();
const toastError = vi.fn();

vi.mock("../../services/book-import", () => ({
	parsePickedFile: (
		picked: { name: string },
		options: { signal: AbortSignal; onProgress: (p: number) => void },
	) =>
		new Promise((resolve, reject) => {
			const parse: Parse = {
				name: picked.name,
				signal: options.signal,
				onProgress: options.onProgress,
				resolve: () => resolve({ payload: { title: picked.name }, extras: {} }),
				reject,
			};
			options.signal.addEventListener("abort", () => reject(new Error("CANCELLED")));
			parses.push(parse);
		}),
}));
vi.mock("../../services/book-import/sources/web-share", () => ({
	pickedFromWebFile: (file: File) => ({ name: file.name }),
}));
vi.mock("../import-staging-context", () => ({ useImportStaging: () => ({ stage }) }));
vi.mock("../../components/toast", () => ({
	toast: { error: (m: string) => toastError(m), warning: (m: string) => toastError(m) },
}));
vi.mock("../../utils/platform", () => ({ IS_DESKTOP: false }));

const { FileDropProvider, useFileDrop } = await import("../file-drop-context");
type FileDrop = NonNullable<ReturnType<typeof useFileDrop>>;

let drop: FileDrop;
let rendered: Rendered;

const Probe = () => {
	const value = useFileDrop();
	if (value) drop = value;
	return null;
};

async function mount(url: string) {
	const root = createRootRoute({
		component: () => (
			<FileDropProvider>
				<Probe />
			</FileDropProvider>
		),
	});
	const router = createRouter({
		routeTree: root,
		history: createMemoryHistory({ initialEntries: [url] }),
	});
	rendered = await render(<RouterProvider router={router} />);
	await flush();
}

const files = (...names: string[]) => names.map((name) => new File(["x"], name));
const stagedNames = () =>
	stage.mock.calls.map(([staged]) => [staged.payload.title, staged.targetCollectionId]);

async function settle(step: () => void) {
	await act(async () => step());
	await flush();
}

beforeEach(() => {
	parses.length = 0;
	stage.mockReset();
	toastError.mockReset();
});
afterEach(() => rendered.unmount());

describe("FileDropProvider", () => {
	it("imports dropped files one at a time and counts files added mid-run", async () => {
		await mount("/");
		await settle(() => drop.importFiles(files("a.epub", "b.epub")));
		expect(parses.map((p) => p.name)).toEqual(["a.epub"]);
		expect(drop.running).toMatchObject({ position: 1, total: 2 });

		await settle(() => parses[0].onProgress(40));
		expect(drop.running).toMatchObject({ progress: 40 });
		await settle(() => drop.importFiles(files("c.epub")));
		expect(drop.running).toMatchObject({ position: 1, total: 3 });

		await settle(() => parses[0].resolve());
		expect(drop.running).toMatchObject({ position: 2, total: 3, progress: 0 });
		await settle(() => parses[1].resolve());
		await settle(() => parses[2].resolve());

		expect(stagedNames()).toEqual([
			["a.epub", undefined],
			["b.epub", undefined],
			["c.epub", undefined],
		]);
		expect(drop.running).toBeNull();
	});

	it("Cancel stops the current file and the queued ones, and keeps what was staged", async () => {
		await mount("/");
		await settle(() => drop.importFiles(files("a.epub", "b.epub", "c.epub")));
		await settle(() => parses[0].resolve());
		expect(parses[1].name).toBe("b.epub");

		await settle(() => drop.cancel());

		expect(parses[1].signal.aborted).toBe(true);
		expect(parses).toHaveLength(2);
		expect(stagedNames()).toEqual([["a.epub", undefined]]);
		expect(drop.running).toBeNull();
		expect(toastError).not.toHaveBeenCalled();
	});

	it("names a file that fails and goes on with the next", async () => {
		await mount("/");
		await settle(() => drop.importFiles(files("bad.epub", "good.epub")));
		await settle(() => parses[0].reject(new Error("boom")));
		await settle(() => parses[1].resolve());
		expect(toastError).toHaveBeenCalledWith("Couldn't import bad.epub");
		expect(stagedNames()).toEqual([["good.epub", undefined]]);
	});

	it("adds to the collection dropped on, else the open one", async () => {
		await mount("/?collection=open-c");
		await settle(() => drop.importFiles(files("a.epub")));
		await settle(() => parses[0].resolve());
		await settle(() => drop.importFiles(files("b.epub"), "sidebar-c"));
		await settle(() => parses[1].resolve());
		expect(stagedNames()).toEqual([
			["a.epub", "open-c"],
			["b.epub", "sidebar-c"],
		]);
	});
});

describe("importNoticeText", () => {
	it("counts files only when there are several", () => {
		expect(importNoticeText({ isLarge: false, progress: 0, position: 1, total: 1 })).toBe(
			"Importing",
		);
		expect(importNoticeText({ isLarge: true, progress: 25, position: 2, total: 3 })).toBe(
			"Importing a large file (2 of 3), 25%",
		);
	});
});
