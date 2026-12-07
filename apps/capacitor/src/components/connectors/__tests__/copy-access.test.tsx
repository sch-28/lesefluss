import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "@/test/book-fixture";
import { click, flush, type Rendered, render } from "@/test/render";

type Row = {
	id: string;
	label: string;
	connectedHere: boolean;
	sharedBy?: string;
	sharedByConnectorId?: string;
};
const state = vi.hoisted(() => ({
	connections: [] as Row[],
	friends: [{ userId: "owen", name: "Owen", handle: "owen" }],
	fileMissing: vi.fn(async () => false),
	pairStarts: [] as unknown[],
}));
vi.mock("@/services/db/hooks/use-connectors", () => ({
	connectorHooks: { useConnections: () => ({ data: state.connections }) },
}));
vi.mock("@/services/social/friends", () => ({
	useRelationships: (enabled: boolean) => ({
		data: enabled ? { friends: state.friends } : undefined,
	}),
}));
vi.mock("@/services/connectors/streamed-book", async (importOriginal) => ({
	...(await importOriginal<object>()),
	isStorageFileMissing: state.fileMissing,
}));
vi.mock("../pair-dialog", () => ({
	PairDialog: ({ start }: { start: unknown }) => {
		if (start) state.pairStarts.push(start);
		return start ? <div data-testid="pair-dialog" /> : null;
	},
}));

const { CopyAccessBadge, CopyAccessNotice, useCopyAccessChecked } = await import("../copy-access");

const copy = makeBook({
	id: "atlas-copy",
	positionUnit: "page",
	isCopy: true,
	copyConnectorId: "owen-c1",
	copyPath: "comics/atlas.cbz",
	copyOwnerId: "owen",
	copyConnectorLabel: "Owen's comics",
});
const shared: Row = {
	id: "row-9",
	label: "Owen's comics",
	connectedHere: true,
	sharedBy: "owen",
	sharedByConnectorId: "owen-c1",
};

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	state.connections = [];
	state.friends = [{ userId: "owen", name: "Owen", handle: "owen" }];
	state.pairStarts = [];
	document.body.innerHTML = "";
	vi.clearAllMocks();
});

const bodyText = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
const button = (name: string) =>
	[...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name) ?? null;

describe("the library card's copy marker (LESE-368.8)", () => {
	it("says Needs access to the connection, with who shared it, when no connection of the owner's is here", async () => {
		view = await render(<CopyAccessBadge book={copy} />);
		expect(view.text()).toBe("Needs access to Owen's comicsShared by Owen");
	});

	it("falls back to the owner's storage when the server names no connection, and to a friend when the owner is unknown", async () => {
		const unnamed = { ...copy, copyConnectorLabel: null };
		view = await render(<CopyAccessBadge book={unnamed} />);
		expect(view.text()).toBe("Needs access to Owen's storageShared by Owen");
		view.unmount();
		state.friends = [];
		view = await render(<CopyAccessBadge book={unnamed} />);
		expect(view.text()).toBe("Needs access to a friend's storageShared by a friend");
	});

	it("says File not found for a path outside the shared folder", async () => {
		state.connections = [shared];
		view = await render(<CopyAccessBadge book={{ ...copy, copyPath: "../secret.cbz" }} />);
		expect(view.text()).toContain("File not found in Owen's comics");
	});

	it("says No longer shared for a former member's copy, without an owner line", async () => {
		const withheld = {
			...copy,
			copyConnectorId: null,
			copyPath: null,
			copyOwnerId: null,
			copyPlaceWithheld: true,
		};
		view = await render(<CopyAccessBadge book={withheld} />);
		expect(view.text()).toBe("No longer shared");
	});

	it("shows nothing for a copy that streams, one kept on this device, or an own book", async () => {
		state.connections = [shared];
		for (const book of [
			copy,
			{ ...copy, filePath: "originals/atlas.cbz" },
			makeBook({ positionUnit: "page", sourceConnectorId: "c1", sourcePath: "a.cbz" }),
		]) {
			view = await render(<CopyAccessBadge book={book} />);
			expect(view.container.innerHTML).toBe("");
			view.unmount();
		}
	});
});

describe("Needs access with Get access (LESE-368.8)", () => {
	it("asks the owner to share the connection, and Scan or enter code opens the receive flow", async () => {
		view = await render(<CopyAccessNotice book={copy} access="needs-access" />);
		expect(view.text()).toContain("Needs access to Owen's comics");
		expect(view.text()).toContain("Shared by Owen");
		await click(view.getButton("Get access"));
		expect(bodyText()).toContain("Get access to Owen's comics");
		expect(bodyText()).toContain(
			"Ask Owen to open Settings → Your storage → Share with someone and show you the code.",
		);
		await click(button("Scan or enter code") as HTMLElement);
		expect(state.pairStarts.at(-1)).toEqual({ mode: "enter" });
		expect(document.querySelector('[data-testid="pair-dialog"]')).not.toBeNull();
		expect(bodyText()).not.toContain("Ask Owen to open");
	});

	it("says the owner may have moved or removed a missing file, with no Get access", async () => {
		view = await render(<CopyAccessNotice book={copy} access="file-missing" />);
		expect(view.text()).toContain("File not found in Owen's comics");
		expect(view.text()).toContain("Owen may have moved or removed it.");
		expect(view.queryButton("Get access")).toBeNull();
	});

	it("offers no Get access on a copy that is no longer shared", async () => {
		view = await render(<CopyAccessNotice book={copy} access="no-longer-shared" />);
		expect(view.text()).toContain("No longer shared");
		expect(view.queryButton("Get access")).toBeNull();
	});
});

describe("a copy's state on the book page (LESE-368.8)", () => {
	async function checked(book: typeof copy) {
		let access: ReturnType<typeof useCopyAccessChecked> = null;
		function Probe() {
			access = useCopyAccessChecked(book);
			return null;
		}
		view = await render(<Probe />);
		for (let i = 0; i < 5; i++) await flush();
		return access;
	}

	it("looks for the file once the place is reachable, and says File not found when it is gone", async () => {
		state.connections = [shared];
		state.fileMissing.mockResolvedValueOnce(true);
		expect(await checked(copy)).toBe("file-missing");
	});

	it("is fine once the file is found, and needs access without a connection", async () => {
		state.connections = [shared];
		expect(await checked(copy)).toBeNull();
		view?.unmount();
		state.connections = [];
		expect(await checked(copy)).toBe("needs-access");
		expect(state.fileMissing).toHaveBeenCalledTimes(1);
	});
});
