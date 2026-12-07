import { createHash } from "node:crypto";
import type React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CollectionSlot } from "@/pages/library/ordered-collection";
import type { Book } from "@/services/db/schema";
import { pageCountOf } from "@/services/page-books";
import { makeBook } from "@/test/book-fixture";
import { click, type Rendered, render } from "@/test/render";

const MB = 1024 * 1024;

const state = vi.hoisted(() => ({
	books: new Map<string, Book>(),
	file: new Uint8Array(0) as Uint8Array,
	asked: [] as Array<{ offset: number; length: number }>,
	failNext: null as string | null,
	gate: null as Promise<void> | null,
	pushes: 0,
	pushFails: false,
	created: [] as unknown[],
	shared: [] as unknown[],
	events: [] as string[],
	filePages: 0,
}));

vi.mock("@/services/db/queries/books", async (importOriginal) => ({
	...(await importOriginal<object>()),
	getBook: async (id: string) => state.books.get(id),
}));
vi.mock("@/services/db/queries/page-books", async (importOriginal) => ({
	...(await importOriginal<object>()),
	setPageBookFingerprint: async (id: string, sha: string) => {
		const book = state.books.get(id);
		if (book && !book.deleted && !book.sourceSha256) {
			state.books.set(id, { ...book, sourceSha256: sha });
		}
	},
}));
vi.mock("@/services/sync", () => ({
	pushSync: async () => {
		state.pushes++;
		state.events.push("push");
		if (state.pushFails) throw new Error("offline");
	},
}));
const invalidated = vi.hoisted(() => [] as unknown[]);
vi.mock("@/services/query-client", () => ({
	queryClient: {
		invalidateQueries: async ({ queryKey }: { queryKey: unknown }) => {
			invalidated.push(queryKey);
		},
	},
}));
vi.mock("@/services/connectors/storage-import", () => ({
	stageStreamedFile: async () => ({ payload: { pageCount: state.filePages } }),
	storageSourceFor: async () => ({
		kind: "s3",
		fileAt: (path: string, name: string) => ({
			kind: "file",
			key: path,
			name,
			size: null,
			sourcePath: path,
			href: path,
		}),
		async readBytes(_href: string, { range }: { range: { offset: number; length: number } }) {
			if (state.gate) await state.gate;
			if (state.failNext) {
				const code = state.failNext;
				state.failNext = null;
				throw new Error(code);
			}
			state.asked.push(range);
			const bytes = state.file;
			const end = Math.min(range.offset + range.length, bytes.byteLength) - 1;
			return {
				status: 206,
				contentRange: `bytes ${range.offset}-${end}/${bytes.byteLength}`,
				bytes: bytes.slice(range.offset, end + 1),
				overflow: false,
				body: "",
			};
		},
	}),
}));
vi.mock("@lesefluss/ui/drawer", async () => {
	const { drawerModule } = await import("../../../test/overlay-mocks");
	const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return { ...drawerModule, DrawerFooter: Pass };
});
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children?: React.ReactNode }) => <a href="/">{children}</a>,
	useRouter: () => ({ navigate: vi.fn() }),
}));
vi.mock("@/components/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/services/social/friends", () => ({
	useRelationships: (enabled: boolean) =>
		enabled
			? {
					isPending: false,
					isError: false,
					isSuccess: true,
					data: { friends: [{ userId: "anna", name: "Anna", handle: "anna", avatarUrl: null }] },
				}
			: { isPending: true, isError: false, isSuccess: false },
}));
vi.mock("@/services/social/buddy-reads", () => ({
	buddyReadErrorReason: () => null,
	buddyReadFailureMessage: () => "failed",
	formatDeadline: () => "",
	paceText: () => "",
	useBuddyRead: () => ({}),
	useBuddyReads: () => ({ data: [] }),
	useCreateBuddyRead: () => ({
		isPending: false,
		mutate: (
			input: unknown,
			{ onSuccess }: { onSuccess: (r: { buddyReadId: string }) => void },
		) => {
			state.created.push(input);
			state.events.push("create");
			onSuccess({ buddyReadId: "br1" });
		},
	}),
}));
vi.mock("@/services/db/hooks/use-connectors", () => ({
	connectorHooks: { useConnections: () => ({ data: [{ id: "c1", sharedBy: null }] }) },
}));
vi.mock("@/services/social/collection-shares", () => ({
	collectionShareFailureMessage: () => "failed",
	useCollectionShares: () => ({
		isPending: false,
		data: { sent: [], received: [], rightsConfirmed: true },
	}),
	useShareCollection: () => ({
		isPending: false,
		mutate: (input: unknown) => {
			state.shared.push(input);
			state.events.push("share");
		},
	}),
	useRevokeCollectionShare: () => ({ mutate: vi.fn(), isPending: false }),
}));

const { _resetFingerprintRunsForTests, fingerprintRunOf, fingerprintStorageBook } = await import(
	"@/services/connectors/storage-fingerprint"
);
const { useStorageReadBlocker } = await import("@/pages/library/storage-read-note");
const { StartBuddyReadSheet } = await import("@/pages/library/book-buddy-read");
const { ShareCollectionSheet } = await import("@/components/social/share-collection-sheet");
const { fingerprintFailureText } = await import("@/components/connectors/storage-fingerprint-note");

/** A PDF of `size` bytes whose content differs per offset, so a skipped or doubled part changes its hash. */
function pdf(size: number): Uint8Array {
	const bytes = new Uint8Array(size);
	for (let i = 0; i < size; i++) bytes[i] = (i * 7 + (i >> 13)) % 251;
	bytes.set(new TextEncoder().encode("%PDF-1.7\n"), 0);
	return bytes;
}
const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const streamed = (over: Partial<Book> = {}) =>
	makeBook({
		id: "runaways",
		title: "Runaways",
		positionUnit: "page",
		fileFormat: "pdf",
		originalFormat: "pdf",
		sourceConnectorId: "c1",
		sourcePath: "comics/runaways.pdf",
		sourceSha256: null,
		...over,
	});

const settle = async (until: () => boolean, tries = 200) => {
	for (let i = 0; i < tries && !until(); i++) {
		await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
	}
	expect(until()).toBe(true);
};

beforeEach(() => {
	_resetFingerprintRunsForTests();
	invalidated.length = 0;
	state.books = new Map([["runaways", streamed()]]);
	state.file = pdf(64 * 1024);
	state.asked = [];
	state.failNext = null;
	state.gate = null;
	state.pushes = 0;
	state.pushFails = false;
	state.created = [];
	state.shared = [];
	state.events = [];
	state.filePages = pageCountOf(streamed());
});

describe("a streamed storage book's fingerprint, read in the background (LESE-389)", () => {
	it("reads a large file in bounded parts, saves the whole file's hash and sends it", async () => {
		state.file = pdf(20 * MB + 123);
		const sha = await fingerprintStorageBook("runaways");
		expect(sha).toBe(sha256Of(state.file));
		expect(state.books.get("runaways")?.sourceSha256).toBe(sha);
		expect(state.pushes).toBe(1);
		const reads = state.asked.filter((r) => r.length > 64 * 1024);
		expect(reads.length).toBeGreaterThanOrEqual(3);
		for (const range of state.asked) expect(range.length).toBeLessThanOrEqual(8 * MB);
		expect(fingerprintRunOf("runaways")).toEqual({ kind: "done", sha256: sha });
		// The read-together panel matches both readers' books by it, so it asks the server again.
		expect(invalidated).toContainEqual(["social", "collection-read"]);
	});

	it("joins a run already under way instead of reading the file twice", async () => {
		const [a, b] = await Promise.all([
			fingerprintStorageBook("runaways"),
			fingerprintStorageBook("runaways"),
		]);
		expect(a).toBe(b);
		const firstOffsets = state.asked.filter((r) => r.offset === 0).length;
		expect(firstOffsets).toBe(1);
		await fingerprintStorageBook("runaways");
		expect(state.asked.filter((r) => r.offset === 0).length).toBe(firstOffsets);
	});

	it("fails plainly, keeps no hash, and a retry reads it", async () => {
		state.failNext = "SOURCE_UNREACHABLE";
		await expect(fingerprintStorageBook("runaways")).rejects.toThrow("SOURCE_UNREACHABLE");
		expect(fingerprintRunOf("runaways")).toEqual({ kind: "failed", code: "SOURCE_UNREACHABLE" });
		expect(state.books.get("runaways")?.sourceSha256).toBeNull();
		expect(await fingerprintStorageBook("runaways")).toBe(sha256Of(state.file));
	});

	it("keeps a found hash when only the send failed, and a retry only sends", async () => {
		state.pushFails = true;
		await expect(fingerprintStorageBook("runaways")).rejects.toThrow("FINGERPRINT_NOT_SENT");
		expect(state.books.get("runaways")?.sourceSha256).toBe(sha256Of(state.file));
		const reads = state.asked.length;
		state.pushFails = false;
		await fingerprintStorageBook("runaways");
		expect(state.asked.length).toBe(reads);
		expect(state.pushes).toBe(2);
	});

	it("refuses a file that is not the book's format", async () => {
		state.books.set("runaways", streamed({ originalFormat: "cbz", fileFormat: "cbz" }));
		await expect(fingerprintStorageBook("runaways")).rejects.toThrow("FINGERPRINT_OTHER_FILE");
		expect(state.books.get("runaways")?.sourceSha256).toBeNull();
	});

	it("refuses a file at the book's place with other pages", async () => {
		state.filePages += 3;
		await expect(fingerprintStorageBook("runaways")).rejects.toThrow("FINGERPRINT_OTHER_FILE");
		expect(state.books.get("runaways")?.sourceSha256).toBeNull();
		expect(state.asked).toEqual([]);
	});
});

function StartSheet({ book }: { book: Book }) {
	const blocker = useStorageReadBlocker(book, true);
	return (
		<StartBuddyReadSheet
			isOpen
			onClose={() => {}}
			isLoggedIn
			bookId={book.id}
			bookTitle={book.title}
			blocker={blocker}
		/>
	);
}

describe("starting a buddy read on a streamed storage book (LESE-389)", () => {
	let view: Rendered | undefined;
	afterEach(() => {
		view?.unmount();
		view = undefined;
	});

	it("reads the file quietly, then the friends show and the buddy read starts", async () => {
		let open = () => {};
		state.gate = new Promise((resolve) => {
			open = resolve;
		});
		view = await render(<StartSheet book={streamed()} />);
		expect(view.text()).toContain("Reading the file from your storage once");
		expect(view.text()).not.toContain("Open it once");
		expect(view.text()).not.toContain("Anna");
		expect(view.queryButton("Start buddy read")).toBeNull();
		open();
		state.gate = null;
		await settle(() => view?.queryButton("Start buddy read") !== null);
		expect(view.text()).not.toContain("Reading the file");
		await click(view.getButton("Start buddy read"));
		expect(state.created).toEqual([{ bookId: "runaways", inviteeIds: [] }]);
		// The server matches friends' copies by the fingerprint, so it is sent before the read is made.
		expect(state.events).toEqual(["push", "create"]);
	});

	it("shows a plain error with Retry, and Retry gets it going", async () => {
		state.failNext = "SOURCE_UNREACHABLE";
		view = await render(<StartSheet book={streamed()} />);
		await settle(() => view?.queryButton("Retry") !== null);
		expect(view.text()).toContain("Couldn't reach your storage.");
		// Full width on a phone, as wide as its label from md up (handbook: desktop buttons).
		expect(view.getButton("Retry").className).toContain("md:self-start");
		expect(view.queryButton("Start buddy read")).toBeNull();
		await click(view.getButton("Retry"));
		await settle(() => view?.queryButton("Start buddy read") !== null);
		expect(state.books.get("runaways")?.sourceSha256).toBe(sha256Of(state.file));
	});

	it("reads again on return when the read broke while the app was in the background (LESE-390)", async () => {
		let visibility: DocumentVisibilityState = "visible";
		const spy = vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
		const goTo = async (next: DocumentVisibilityState) => {
			visibility = next;
			await act(async () => document.dispatchEvent(new Event("visibilitychange")));
		};
		try {
			let open = () => {};
			state.gate = new Promise((resolve) => {
				open = resolve;
			});
			view = await render(<StartSheet book={streamed()} />);
			await goTo("hidden");
			state.failNext = "SOURCE_UNREACHABLE";
			open();
			state.gate = null;
			await settle(() => fingerprintRunOf("runaways")?.kind === "failed");
			expect(view.text()).toContain("Reading the file from your storage once");
			expect(view.text()).not.toContain("Couldn't reach your storage");
			expect(view.queryButton("Retry")).toBeNull();
			await goTo("visible");
			await settle(() => view?.queryButton("Start buddy read") !== null);
			expect(view.text()).not.toContain("Couldn't reach your storage");
			expect(state.books.get("runaways")?.sourceSha256).toBe(sha256Of(state.file));
		} finally {
			spy.mockRestore();
		}
	});

	it("shows the failure when the read on return fails too, and never retries a missing file (LESE-390)", async () => {
		let visibility: DocumentVisibilityState = "visible";
		const spy = vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
		const goTo = async (next: DocumentVisibilityState) => {
			visibility = next;
			await act(async () => document.dispatchEvent(new Event("visibilitychange")));
		};
		try {
			let open = () => {};
			state.gate = new Promise((resolve) => {
				open = resolve;
			});
			view = await render(<StartSheet book={streamed()} />);
			await goTo("hidden");
			state.failNext = "SOURCE_UNREACHABLE";
			open();
			await settle(() => fingerprintRunOf("runaways")?.kind === "failed");
			expect(view.queryButton("Retry")).toBeNull();
			state.gate = new Promise((resolve) => {
				open = resolve;
			});
			await goTo("visible");
			state.failNext = "SOURCE_UNREACHABLE";
			open();
			state.gate = null;
			await settle(() => view?.queryButton("Retry") !== null);
			expect(view.text()).toContain("Couldn't reach your storage.");

			state.gate = new Promise((resolve) => {
				open = resolve;
			});
			await click(view.getButton("Retry"));
			await goTo("hidden");
			state.failNext = "SOURCE_NOT_FOUND";
			open();
			state.gate = null;
			await settle(() => view?.queryButton("Retry") !== null);
			expect(view.text()).toContain("This file is no longer there.");
		} finally {
			spy.mockRestore();
		}
	});

	it("keeps the finished fingerprint when the sheet is left while the file is read", async () => {
		let open = () => {};
		state.gate = new Promise((resolve) => {
			open = resolve;
		});
		view = await render(<StartSheet book={streamed()} />);
		expect(view.text()).toContain("Reading the file from your storage once");
		view.unmount();
		view = undefined;
		open();
		state.gate = null;
		await settle(() => fingerprintRunOf("runaways")?.kind === "done");
		expect(state.books.get("runaways")?.sourceSha256).toBe(sha256Of(state.file));
		expect(state.pushes).toBe(1);
	});

	it("reads nothing for a book whose fingerprint is known", async () => {
		view = await render(<StartSheet book={streamed({ sourceSha256: "b".repeat(64) })} />);
		expect(view.queryButton("Start buddy read")).not.toBeNull();
		expect(state.asked).toEqual([]);
	});
});

describe("sharing a list that holds a streamed storage book (LESE-389)", () => {
	let view: Rendered | undefined;
	afterEach(() => {
		view?.unmount();
		view = undefined;
	});

	const slots = (): CollectionSlot[] => [
		{ kind: "book", row: { book: streamed() } as never, index: 1 },
		{
			kind: "book",
			row: {
				book: makeBook({ id: "other", title: "Pride", sourceSha256: "c".repeat(64) }),
			} as never,
			index: 2,
		},
	];

	it("fingerprints the book before the list goes out, so its place carries the match", async () => {
		let open = () => {};
		state.gate = new Promise((resolve) => {
			open = resolve;
		});
		view = await render(
			<ShareCollectionSheet
				isOpen
				onClose={() => {}}
				collectionId="c1"
				collectionName="Runaways"
				slots={slots()}
				asksToReadTogether
			/>,
		);
		await act(async () =>
			view?.container.querySelector<HTMLButtonElement>('[role="radio"]')?.click(),
		);
		expect(view.text()).toContain("Reading the file from your storage once");
		expect(view.getButton("Share with Anna").disabled).toBe(true);
		open();
		state.gate = null;
		await settle(() => view?.getButton("Share with Anna").disabled === false);
		await click(view.getButton("Share with Anna"));
		const [sent] = state.shared as Array<{
			readTogether?: boolean;
			entries: Array<{ title: string; sourceSha256: string | null }>;
		}>;
		expect(sent?.readTogether).toBe(true);
		expect(sent?.entries.map((e) => [e.title, e.sourceSha256])).toEqual([
			["Runaways", sha256Of(state.file)],
			["Pride", "c".repeat(64)],
		]);
		expect(state.events).toEqual(["push", "share"]);
	});

	it("holds the share on a failed read until Retry finds the file", async () => {
		state.failNext = "SOURCE_NOT_FOUND";
		view = await render(
			<ShareCollectionSheet
				isOpen
				onClose={() => {}}
				collectionId="c1"
				collectionName="Runaways"
				slots={slots()}
			/>,
		);
		await act(async () =>
			view?.container.querySelector<HTMLButtonElement>('[role="radio"]')?.click(),
		);
		await settle(() => view?.queryButton("Retry") !== null);
		expect(view.text()).toContain("This file is no longer there.");
		expect(view.getButton("Share with Anna").disabled).toBe(true);
		await click(view.getButton("Retry"));
		await settle(() => view?.getButton("Share with Anna").disabled === false);
	});
});

describe("a storage read's failure text (LESE-391)", () => {
	it("asks for the storage's name and password, never a catalog's", () => {
		const text = fingerprintFailureText("SOURCE_LOGIN_NEEDED");
		expect(text).toBe(
			"Your storage needs a name and password. Add them in Settings → Your storage.",
		);
		expect(text.toLowerCase()).not.toContain("catalog");
	});
});
