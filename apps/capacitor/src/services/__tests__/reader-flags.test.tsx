import type { ReaderFlags } from "@lesefluss/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flush, type Rendered, render } from "../../test/render";

vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" },
}));
vi.mock("../sync/auth-client", () => ({ SYNC_URL: "https://sync.test", syncAuthClient: null }));
const getBook = vi.hoisted(() => vi.fn());
vi.mock("../db/queries", () => ({ queries: { getBook, getBookContent: vi.fn() } }));

const FLAGS_KEY = "lesefluss:reader-flags";
const legacyHash: ReaderFlags = {
	v: 1,
	readerDefault: "new",
	legacy: { contentHashes: ["hash-old"], originKeyPrefixes: [] },
};

let fetchMock = vi.fn();
let view: Rendered | undefined;

beforeEach(() => {
	localStorage.clear();
	localStorage.setItem("lesefluss:labs-new-reader", "1");
	fetchMock = vi.fn();
	vi.stubGlobal("fetch", fetchMock);
	getBook.mockReset();
});

afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.unstubAllGlobals();
	// The flag module reads the stored flag once at load; each test starts a new launch.
	vi.resetModules();
});

const load = () => import("../reader-flags");
const answer = (body: unknown, ok = true) =>
	fetchMock.mockResolvedValueOnce({ ok, json: async () => body });

describe("which reader opens a book (LESE-92.11)", () => {
	it("keeps the legacy reader while the labs reader is off, whatever the flag or the choice", async () => {
		const { readerFor, setReaderChoice } = await load();
		setReaderChoice("b", "new");
		expect(readerFor("b", null, false)).toBe("legacy");
	});

	it("keeps a release build without labs on the legacy reader, even with the server's unset default stored (LESE-260)", async () => {
		vi.stubEnv("DEV", false);
		vi.stubEnv("VITE_APP_VARIANT", "release");
		localStorage.removeItem("lesefluss:labs-new-reader");
		localStorage.setItem(
			FLAGS_KEY,
			JSON.stringify({
				v: 0,
				readerDefault: "new",
				legacy: { contentHashes: [], originKeyPrefixes: [] },
			}),
		);
		try {
			const { readerFor, watchReaderFlags } = await load();
			expect(readerFor("b", null)).toBe("legacy");
			watchReaderFlags()();
			expect(fetchMock).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("keeps a release build with labs unlocked but the new reader never turned on on the legacy reader (LESE-260)", async () => {
		vi.stubEnv("DEV", false);
		vi.stubEnv("VITE_APP_VARIANT", "release");
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		localStorage.removeItem("lesefluss:labs-new-reader");
		try {
			const { readerFor } = await load();
			expect(readerFor("b", null)).toBe("legacy");
		} finally {
			localStorage.removeItem("lesefluss:labs-unlocked");
			vi.unstubAllEnvs();
		}
	});

	it("opens the new reader under labs while no flag was ever fetched: nothing flips the default", async () => {
		const { readerFor } = await load();
		expect(readerFor("b", null, true)).toBe("new");
	});

	it("sends a book the flag names to the legacy reader, and the book's own choice wins over it", async () => {
		localStorage.setItem(FLAGS_KEY, JSON.stringify(legacyHash));
		const { readerFor, setReaderChoice } = await load();
		const old = { contentHash: "hash-old", originKey: null, formatVersion: 2 };
		expect(readerFor("b", null, true)).toBeNull();
		expect(readerFor("b", old, true)).toBe("legacy");
		expect(readerFor("b", { ...old, contentHash: "other" }, true)).toBe("new");
		setReaderChoice("b", "new");
		expect(readerFor("b", old, true)).toBe("new");
		setReaderChoice("b", null);
		expect(readerFor("b", old, true)).toBe("legacy");
	});

	it("keeps the last good flag across a launch, and through a bad answer or no network", async () => {
		answer(legacyHash);
		let flags = await load();
		await flags.refreshReaderFlags();
		expect(fetchMock).toHaveBeenCalledWith("https://sync.test/api/reader-flags");
		vi.resetModules();
		flags = await load();
		expect(flags.lastReaderFlags()).toEqual(legacyHash);

		answer({ v: "x", readerDefault: "legacy" });
		await flags.refreshReaderFlags();
		answer({}, false);
		await flags.refreshReaderFlags();
		fetchMock.mockRejectedValueOnce(new TypeError("offline"));
		await flags.refreshReaderFlags();
		expect(flags.lastReaderFlags()).toEqual(legacyHash);
	});

	it("fetches on start and on resume, only while the labs reader is on", async () => {
		fetchMock.mockResolvedValue({ ok: true, json: async () => legacyHash });
		const { watchReaderFlags } = await load();
		const stop = watchReaderFlags();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		document.dispatchEvent(new Event("visibilitychange"));
		expect(fetchMock).toHaveBeenCalledTimes(2);
		(await import("../reader-labs")).setNewReaderOn(false);
		document.dispatchEvent(new Event("visibilitychange"));
		expect(fetchMock).toHaveBeenCalledTimes(2);
		stop();
	});

	it("has the book menu offer the reader not showing the book, and outside it the one it would not open in", async () => {
		localStorage.setItem(FLAGS_KEY, JSON.stringify(legacyHash));
		const { otherReaderFor, noteShownReader } = await load();
		const book = { id: "b", contentHash: "hash-old", originKey: null };
		expect(otherReaderFor(book)).toBe("new");
		expect(otherReaderFor({ ...book, contentHash: "other" })).toBe("legacy");
		noteShownReader("b", "new");
		expect(otherReaderFor(book)).toBe("legacy");
	});

	it("reads the markup's format version without parsing it all", async () => {
		const { formatVersionOf } = await load();
		expect(formatVersionOf('{"formatVersion": 3,"blocks":[]}')).toBe(3);
		expect(formatVersionOf(null)).toBe(0);
	});
});

describe("a page book's reader (LESE-262.28)", () => {
	it("opens in the new reader with labs off, a legacy choice and a legacy default alike", async () => {
		const { useBookReader } = await import("../use-book-reader");
		const { setReaderChoice } = await load();
		localStorage.removeItem("lesefluss:labs-new-reader");
		localStorage.setItem(FLAGS_KEY, JSON.stringify({ ...legacyHash, readerDefault: "legacy" }));
		setReaderChoice("p", "legacy");
		getBook.mockImplementation(async (id: string) =>
			id === "p" ? { id, positionUnit: "page" } : { id, positionUnit: "word" },
		);
		function Probe({ id }: { id: string }) {
			return <div data-reader={useBookReader(id) ?? ""} />;
		}
		view = await render(<Probe id="p" />);
		const shown = () => view?.container.querySelector("div")?.getAttribute("data-reader");
		await vi.waitFor(() => expect(shown()).toBe("new"));
		await view.rerender(<Probe id="w" />);
		await vi.waitFor(() => expect(shown()).toBe("legacy"));
	});
});

describe("switching the reader of an open book (LESE-92.11)", () => {
	it("lands the open reader's position and reloads the book row before the other reader opens", async () => {
		const { useBookReader } = await import("../use-book-reader");
		const { setReaderChoice } = await load();
		const { registerPositionFlush } = await import("../position-flush");
		const steps: string[] = [];
		let release: () => void = () => {};
		const stopFlush = registerPositionFlush(
			() =>
				new Promise<void>((resolve) => {
					steps.push("flush");
					release = resolve;
				}),
		);
		function Probe() {
			const reader = useBookReader("b");
			steps.push(`shown:${reader}`);
			return <div data-reader={reader ?? ""} />;
		}
		view = await render(<Probe />);
		const invalidate = vi.spyOn(view.queryClient, "invalidateQueries");
		view.queryClient.setQueryData(["books", "b", "content"], { markup: null });
		const shown = () => view?.container.querySelector("div")?.getAttribute("data-reader");
		await vi.waitFor(() => expect(shown()).toBe("new"));

		setReaderChoice("b", "legacy");
		await flush();
		expect(steps).toContain("flush");
		expect(shown()).toBe("new");
		release();
		await vi.waitFor(() => expect(shown()).toBe("legacy"));
		expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ["books", "b"] }));
		expect(view.queryClient.getQueryState(["books", "b", "content"])?.isInvalidated).toBe(false);
		expect(steps.indexOf("flush")).toBeLessThan(steps.indexOf("shown:legacy"));
		stopFlush();
	});
});
