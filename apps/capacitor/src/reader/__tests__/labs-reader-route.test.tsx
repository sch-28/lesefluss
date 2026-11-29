import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flush, type Rendered, render } from "../../test/render";

const shellModule = vi.hoisted(() => ({ loaded: false }));
const updateBook = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	createFileRoute: () => (options: unknown) => ({
		options,
		useParams: () => ({ id: "book-1" }),
		useSearch: () => ({}),
		useNavigate: () => vi.fn(),
	}),
}));
vi.mock("@/pages/reader", () => ({
	default: ({ id }: { id: string }) => <div data-testid="legacy-reader" data-book-id={id} />,
}));
vi.mock("@/contexts/sync-context-value", () => ({ useSyncContext: () => ({ isLoggedIn: false }) }));
vi.mock("@/contexts/theme-context", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useTheme: () => ({ theme: "light" }),
}));
vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
// The book row exists: a missing one shows the not-found page instead of the shell.
vi.mock("@/services/db/queries", () => ({
	queries: {
		updateBook,
		getBook: async (id: string) => ({ id, title: "Book", wordPosition: 0, seriesId: null }),
	},
}));
vi.mock("@/reader/shell/labs-reader-shell", async (importOriginal) => {
	shellModule.loaded = true;
	return importOriginal();
});

const route = (await import("@/routes/tabs/reader.$id")).Route as unknown as {
	options: { component: React.FC & { preload?: () => Promise<void> } };
};
const ReaderRoute = route.options.component;
// Route files are code-split, so the component is lazy: load it before rendering.
await ReaderRoute.preload?.();

let view: Rendered | undefined;

async function renderRoute(): Promise<Rendered> {
	view = await render(<ReaderRoute />);
	await settled(view);
	return view;
}

/** The lazy shell commits once its chunk has loaded, which takes seconds on a cold transform under load. */
const SETTLE_MS = 15_000;

async function settled(r: Rendered): Promise<void> {
	const deadline = Date.now() + SETTLE_MS;
	while (Date.now() < deadline && !legacyReader(r) && !labsReader(r)) {
		await flush();
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

const legacyReader = (r: Rendered) => r.container.querySelector("[data-testid=legacy-reader]");
const labsReader = (r: Rendered) => r.container.querySelector("[data-testid=labs-reader]");

beforeEach(() => {
	localStorage.clear();
});

afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.unstubAllEnvs();
});

describe("the reader route (LESE-302.6)", () => {
	it(
		"opens the new reader in a release build with no labs flag stored",
		async () => {
			vi.stubEnv("DEV", false);
			const r = await renderRoute();
			expect(labsReader(r)?.getAttribute("data-book-id")).toBe("book-1");
			expect(legacyReader(r)).toBeNull();
			expect(shellModule.loaded).toBe(true);
			expect(updateBook).not.toHaveBeenCalled();
		},
		SETTLE_MS + 5_000,
	);

	it(
		"opens the new reader whatever the old labs, per-book and flag keys say",
		async () => {
			vi.stubEnv("DEV", false);
			localStorage.setItem("lesefluss:labs-unlocked", "1");
			localStorage.setItem("lesefluss:labs-new-reader", "0");
			localStorage.setItem("lesefluss:reader-choice:book-1", "legacy");
			localStorage.setItem(
				"lesefluss:reader-flags",
				JSON.stringify({
					v: 1,
					readerDefault: "legacy",
					legacy: { contentHashes: [], originKeyPrefixes: [""] },
				}),
			);
			const r = await renderRoute();
			expect(labsReader(r)?.getAttribute("data-book-id")).toBe("book-1");
			expect(legacyReader(r)).toBeNull();
			expect(updateBook).not.toHaveBeenCalled();
		},
		SETTLE_MS + 5_000,
	);
});
