import type React from "react";
import { act, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShareCardData } from "../../../services/share-card/render";
import { click, flush, type Rendered, render } from "../../../test/render";

const state = vi.hoisted(() => ({
	handle: "jan" as string | null,
	render: vi.fn(),
	share: vi.fn(),
	/** Real vaul reports the exit only for closes it starts itself, not a controlled close. */
	reportsControlledExit: true,
}));

vi.mock("../use-share-handle", () => ({ useShareHandle: () => state.handle }));
vi.mock("../../../services/share-card/render", () => ({ renderShareCard: state.render }));
vi.mock("../../../services/share-card/share", () => ({ shareCardImage: state.share }));
vi.mock("../../toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@lesefluss/ui/drawer", () => {
	const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return {
		Drawer: (p: {
			open: boolean;
			children: React.ReactNode;
			onAnimationEnd?: (open: boolean) => void;
		}) => {
			useEffect(() => {
				if (!p.open && state.reportsControlledExit) p.onAnimationEnd?.(false);
			}, [p.open, p.onAnimationEnd]);
			return p.open ? <div data-testid="sheet">{p.children}</div> : null;
		},
		// Like the real drawer's portal: the content mounts after the sheet's first commit.
		DrawerContent: ({ children }: { children?: React.ReactNode }) => {
			const [isMounted, setIsMounted] = useState(false);
			useEffect(() => setIsMounted(true), []);
			return isMounted ? <div>{children}</div> : null;
		},
		DrawerTitle: Pass,
		DrawerDescription: Pass,
		DrawerFooter: Pass,
	};
});

const { ShareCardSheet } = await import("../share-card-sheet");

const card: ShareCardData = {
	kind: "book",
	kicker: "Finished · Nov 2026",
	title: "Morning Star",
	author: "Pierce Brown",
	cover: null,
	tiles: [{ label: "wpm", value: "262" }],
	handle: null,
};
const blob = new Blob(["png"], { type: "image/png" });
const onClose = vi.fn();

let view: Rendered | undefined;
beforeEach(() => {
	state.handle = "jan";
	state.render.mockReset().mockResolvedValue(blob);
	state.share.mockReset().mockResolvedValue("shared");
	onClose.mockReset();
	state.reportsControlledExit = true;
	URL.createObjectURL = vi.fn(() => "blob:card");
	URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
	view?.unmount();
	view = undefined;
});

async function open() {
	view = await render(
		<ShareCardSheet card={card} onClose={onClose} filename="lesefluss-finished" />,
	);
	await flush();
	return view;
}

const lastRender = () =>
	state.render.mock.calls.at(-1) as [Extract<ShareCardData, { kind: "book" }>, object];

describe("ShareCardSheet", () => {
	it("draws a story card with the reader's handle and hands it to the share sheet", async () => {
		const v = await open();
		expect(lastRender()).toEqual([
			{ ...card, handle: "jan" },
			{ format: "story", showHandle: true },
		]);
		expect(v.container.querySelector("[data-testid=share-card-preview]")).not.toBeNull();
		await click(v.getButton("Share"));
		expect(state.share).toHaveBeenCalledWith(blob, "lesefluss-finished-story.png");
		expect(onClose).toHaveBeenCalled();
	});

	it("redraws as a square and without the handle once toggled off", async () => {
		const v = await open();
		expect(v.getButton("Square").closest('[data-slot="segmented-control"]')).not.toBeNull();
		await click(v.getButton("Square"));
		expect(lastRender()[1]).toEqual({ format: "square", showHandle: true });
		const toggle = v.container.querySelector<HTMLElement>("[aria-labelledby=share-card-handle]");
		if (!toggle) throw new Error("no handle toggle");
		await click(toggle);
		expect(lastRender()[1]).toEqual({ format: "square", showHandle: false });
		await click(v.getButton("Share"));
		expect(state.share).toHaveBeenCalledWith(blob, "lesefluss-finished-square.png");
	});

	it("offers no handle toggle to a reader without a handle", async () => {
		state.handle = null;
		const v = await open();
		expect(v.text()).not.toContain("Show @");
		expect(lastRender()[0].handle).toBeNull();
	});

	it("stays open when the share sheet is cancelled", async () => {
		state.share.mockResolvedValue("cancelled");
		const v = await open();
		await click(v.getButton("Share"));
		expect(onClose).not.toHaveBeenCalled();
		expect(v.container.querySelector("[data-testid=sheet]")).not.toBeNull();
	});

	it("offers neither the format switch nor the image action while the image is not offered", async () => {
		view = await render(
			<ShareCardSheet
				card={card}
				onClose={onClose}
				filename="lesefluss-finished"
				isImageOffered={false}
				secondary={<button type="button">Share as text</button>}
			/>,
		);
		await flush();
		expect(view.queryButton("Square")).toBeNull();
		expect(view.queryButton("Share")).toBeNull();
		expect(view.queryButton("Share as text")).not.toBeNull();
	});
});

describe("ShareCardSheet closing from inside", () => {
	const sheet = (closeRef: { current: (() => void) | null }) => (
		<ShareCardSheet card={card} onClose={onClose} filename="x" closeRef={closeRef} />
	);

	it("reports the close once the exit has run, though the drawer never reports it (LESE-118.3)", async () => {
		state.reportsControlledExit = false;
		const closeRef = { current: null as (() => void) | null };
		view = await render(sheet(closeRef));
		await flush();
		vi.useFakeTimers();
		try {
			act(() => closeRef.current?.());
			expect(onClose).not.toHaveBeenCalled();
			act(() => vi.advanceTimersByTime(500));
			expect(onClose).toHaveBeenCalledOnce();
		} finally {
			vi.useRealTimers();
		}
	});

	it("reports it only once when the drawer reports the exit too", async () => {
		const closeRef = { current: null as (() => void) | null };
		view = await render(sheet(closeRef));
		await flush();
		vi.useFakeTimers();
		try {
			act(() => closeRef.current?.());
			act(() => vi.advanceTimersByTime(500));
			expect(onClose).toHaveBeenCalledOnce();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("ShareCardSheet height between steps", () => {
	let bodyHeight = 0;
	let resized: (() => void) | undefined;

	beforeEach(() => {
		bodyHeight = 0;
		resized = undefined;
		vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => bodyHeight);
		vi.stubGlobal(
			"ResizeObserver",
			class {
				constructor(callback: () => void) {
					resized = callback;
				}
				observe() {}
				disconnect() {}
			},
		);
	});
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	const sheet = (panel?: React.ReactNode) => (
		<ShareCardSheet card={card} onClose={onClose} filename="lesefluss-finished" panel={panel} />
	);
	const bodyMinHeight = (v: Rendered) =>
		v.container.querySelector<HTMLElement>("[data-testid=share-card-body]")?.style.minHeight;

	it("gives a further step the card step's settled height, not the height at open", async () => {
		bodyHeight = 393;
		view = await render(sheet());
		await flush();
		bodyHeight = 544;
		await act(async () => resized?.());
		await view.rerender(sheet(<p>Friends step</p>));
		expect(view.text()).toContain("Friends step");
		expect(bodyMinHeight(view)).toBe("544px");
	});
});
