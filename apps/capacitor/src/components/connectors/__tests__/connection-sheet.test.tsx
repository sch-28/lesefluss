import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "../../../services/connectors/connections";
import type { ConnectorConfig } from "../../../services/connectors/types";
import { click, flush, type Rendered, render } from "../../../test/render";

const state = vi.hoisted(() => ({
	isDesktop: false,
	held: null as ConnectorConfig | null,
	mutate: (() => {}) as (
		input: unknown,
		opts: { onSuccess: (row: { label: string }) => void },
	) => void,
}));

vi.mock("../../../hooks/use-media-query", () => ({ useDesktopOverlay: () => state.isDesktop }));
vi.mock(
	"@lesefluss/ui/drawer",
	async () => (await import("../../../test/overlay-mocks")).drawerModule,
);
vi.mock("@lesefluss/ui/dialog", async () => {
	const { MockOverlay } = await import("../../../test/overlay-mocks");
	const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return {
		Dialog: (p: { open: boolean; children?: React.ReactNode }) => (
			<MockOverlay testId="dialog" {...p} />
		),
		DialogContent: Pass,
		DialogHeader: Pass,
		DialogTitle: Pass,
	};
});
vi.mock("../../../services/connectors/secrets", () => ({
	loadConnectorConfig: vi.fn(async () => state.held),
}));
vi.mock("../../../services/db/hooks", () => ({
	queryHooks: {
		useSaveConnection: () => ({
			isPending: false,
			mutate: (input: unknown, opts: { onSuccess: (row: { label: string }) => void }) =>
				state.mutate(input, opts),
		}),
	},
}));
vi.mock("../../toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const testConnection = vi.hoisted(() => vi.fn());
vi.mock("../../../services/connectors/connections", async (actual) => ({
	...(await actual<typeof import("../../../services/connectors/connections")>()),
	testConnection,
}));

const { ConnectionSheet } = await import("../connection-sheet");

async function type(field: HTMLInputElement, value: string) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

const inputLabelled = (view: Rendered, label: string) => {
	const labelEl = [...view.container.querySelectorAll("label")].find(
		(l) => l.textContent === label,
	);
	const input =
		labelEl && view.container.querySelector<HTMLInputElement>(`#${CSS.escape(labelEl.htmlFor)}`);
	if (!input) throw new Error(`No input labelled ${label}`);
	return input;
};

const shelf: Connection = {
	id: "c1",
	kind: "s3",
	label: "Shelf",
	displayHost: "s3.example.com",
	plainHttp: false,
	deleted: false,
	createdAt: 1,
	updatedAt: 1,
	sharedBy: null,
	sharedByConnectorId: null,
	sharedByName: null,
	connectedHere: true,
	keysRemembered: false,
};

const heldS3: ConnectorConfig = {
	kind: "s3",
	endpoint: "https://s3.example.com",
	region: "eu-central",
	bucket: "comics",
	prefix: "",
	pathStyle: true,
	accessKeyId: "AKID",
	secretAccessKey: "secret",
	plainHttpConfirmed: false,
};

let view: Rendered | undefined;
beforeEach(() => {
	state.isDesktop = false;
	state.held = null;
	state.mutate = () => {};
	testConnection.mockReset();
});
afterEach(() => view?.unmount());

describe("the connection sheet (LESE-365)", () => {
	it("shows what keeps a draft from saving at the field it is about", async () => {
		view = await render(<ConnectionSheet open onClose={() => {}} />);
		await click(view.getButton("Save"));
		const endpoint = inputLabelled(view, "Endpoint");
		expect(endpoint.getAttribute("aria-invalid")).toBe("true");

		await type(endpoint, "https://s3.example.com");
		expect(endpoint.getAttribute("aria-invalid")).toBeNull();
		await type(inputLabelled(view, "Bucket"), "X");
		await click(view.getButton("Test connection"));
		const bucket = inputLabelled(view, "Bucket");
		expect(bucket.getAttribute("aria-invalid")).toBe("true");
		expect(bucket.closest("[data-slot=field]")?.textContent ?? view.text()).toContain(
			"Bucket names are 3 to 63",
		);
		expect(testConnection).not.toHaveBeenCalled();
	});

	it("keeps what was typed when the sheet turns into a dialog, and forgets it on close", async () => {
		view = await render(<ConnectionSheet open onClose={() => {}} />);
		await type(inputLabelled(view, "Endpoint"), "https://s3.example.com");
		state.isDesktop = true;
		await view.rerender(<ConnectionSheet open onClose={() => {}} />);
		expect(view.container.querySelector('[data-testid="dialog"]')).not.toBeNull();
		expect(inputLabelled(view, "Endpoint").value).toBe("https://s3.example.com");

		await view.rerender(<ConnectionSheet open={false} onClose={() => {}} />);
		await view.rerender(<ConnectionSheet open onClose={() => {}} />);
		expect(inputLabelled(view, "Endpoint").value).toBe("");
	});

	it("says what a read-only key gives up, and keeps the secret out of password autofill (LESE-413.7)", async () => {
		state.held = heldS3;
		view = await render(<ConnectionSheet open existing={shelf} onClose={vi.fn()} />);
		await flush();
		expect(view.text()).toContain(
			"A read-only key is safest, but books can't be stored or moved there.",
		);
		expect(view.text()).not.toContain("Use a read-only key for this bucket only");
		await click(view.getButton("How"));
		expect(view.text()).toContain("s3:PutObject and s3:DeleteObject to store books there.");
		const secret = inputLabelled(view, "Secret access key");
		expect(secret.type).toBe("password");
		expect(secret.getAttribute("autocomplete")).toBe("off");
	});

	it("edits a connection set up here: filled in, saved onto the same connection", async () => {
		state.held = heldS3;
		const saved = vi.fn();
		state.mutate = (input, opts) => {
			saved(input);
			opts.onSuccess({ label: "Shelf" });
		};
		const onClose = vi.fn();
		view = await render(<ConnectionSheet open existing={shelf} onClose={onClose} />);
		await flush();
		expect(view.text()).toContain("Edit Shelf");
		expect(inputLabelled(view, "Bucket").value).toBe("comics");
		expect(inputLabelled(view, "Secret access key").value).toBe("secret");
		// Path-style is set, so Advanced opens with it.
		expect(view.text()).toContain("Path-style addresses");

		await type(inputLabelled(view, "Bucket"), "manga");
		await click(view.getButton("Save"));
		expect(saved).toHaveBeenCalledWith(
			expect.objectContaining({
				existingId: "c1",
				config: expect.objectContaining({ bucket: "manga", accessKeyId: "AKID" }),
			}),
		);
		expect(onClose).toHaveBeenCalled();
	});

	it("brings a test's answer into view", async () => {
		const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
		state.held = heldS3;
		testConnection.mockResolvedValue({ ok: true, detail: "Read 1 file" });
		view = await render(<ConnectionSheet open existing={shelf} onClose={() => {}} />);
		await flush();
		scroll.mockClear();
		await click(view.getButton("Test connection"));
		expect(view.text()).toContain("Read 1 file");
		expect(scroll).toHaveBeenCalled();
		expect(scroll.mock.contexts.at(-1)).toBe(
			view.container.querySelector('[role="status"]')?.parentElement,
		);
		scroll.mockRestore();
	});

	it("brings the Advanced fields into view when opened", async () => {
		const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
		view = await render(<ConnectionSheet open onClose={() => {}} />);
		await flush();
		scroll.mockClear();
		await click(view.getButton("Advanced"));
		expect(view.text()).toContain("Path-style addresses");
		expect(scroll).toHaveBeenCalled();
		scroll.mockRestore();
	});
});
