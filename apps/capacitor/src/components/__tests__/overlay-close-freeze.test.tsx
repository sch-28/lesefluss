import { AlertDialog, AlertDialogContent, AlertDialogTitle } from "@lesefluss/ui/alert-dialog";
import { Dialog, DialogContent, DialogTitle } from "@lesefluss/ui/dialog";
import { Drawer, DrawerContent, DrawerTitle } from "@lesefluss/ui/drawer";
import { Sheet, SheetContent, SheetTitle } from "@lesefluss/ui/sheet";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CollectionWithCount } from "../../services/db/queries/collections";
import { flush, type Rendered, render } from "../../test/render";

vi.mock("../../services/db/hooks", () => ({
	queryHooks: {
		useDeleteCollection: () => ({ mutate: vi.fn() }),
		useBulkBookActions: () => ({ run: vi.fn() }),
	},
}));
vi.mock("../../services/db/queries", () => ({ queries: {} }));

const { CollectionDeleteConfirm } = await import("../collections/collection-delete-confirm");
const { ConfirmDialog } = await import("../confirm-dialog");

/** A changed animation name keeps a closing panel mounted, as its exit animation does in a browser. */
const EXIT_ANIMATION = `
	[data-state="open"] { animation-name: enter; }
	[data-state="closed"] { animation-name: exit; }
`;

let view: Rendered | undefined;
let style: HTMLStyleElement;
beforeEach(() => {
	style = document.createElement("style");
	style.textContent = EXIT_ANIMATION;
	document.head.appendChild(style);
});
afterEach(() => {
	view?.unmount();
	view = undefined;
	style.remove();
	document.body.innerHTML = "";
	document.body.style.pointerEvents = "";
});

/** Content derived from a target that is cleared in the same render that closes the overlay. */
type Overlay = (p: { target: string | null }) => React.ReactElement;

const overlays: [string, Overlay, string][] = [
	[
		"Dialog",
		({ target }) => (
			<Dialog open={target !== null} onOpenChange={() => {}}>
				<DialogContent aria-describedby={undefined}>
					<DialogTitle>Title</DialogTitle>
					{target && <p>{target}</p>}
				</DialogContent>
			</Dialog>
		),
		"dialog",
	],
	[
		"AlertDialog",
		({ target }) => (
			<AlertDialog open={target !== null} onOpenChange={() => {}}>
				<AlertDialogContent aria-describedby={undefined}>
					<AlertDialogTitle>Title</AlertDialogTitle>
					{target && <p>{target}</p>}
				</AlertDialogContent>
			</AlertDialog>
		),
		"alert-dialog",
	],
	[
		"Sheet",
		({ target }) => (
			<Sheet open={target !== null} onOpenChange={() => {}}>
				<SheetContent aria-describedby={undefined}>
					<SheetTitle>Title</SheetTitle>
					{target && <p>{target}</p>}
				</SheetContent>
			</Sheet>
		),
		"sheet",
	],
	[
		"Drawer",
		({ target }) => (
			<Drawer open={target !== null} onOpenChange={() => {}}>
				<DrawerContent aria-describedby={undefined}>
					<DrawerTitle>Title</DrawerTitle>
					{target && <p>{target}</p>}
				</DrawerContent>
			</Drawer>
		),
		"drawer",
	],
];

const panel = (slot: string) => document.querySelector(`[data-slot="${slot}-content"]`);

describe.each(overlays)("%s closing", (_, Overlay, slot) => {
	it("keeps showing what it showed while it animates out", async () => {
		view = await render(<Overlay target="Moby Dick" />);
		await flush();
		await view.rerender(<Overlay target={null} />);
		expect(panel(slot)?.getAttribute("data-state")).toBe("closed");
		expect(panel(slot)?.textContent).toContain("Moby Dick");
	});

	it("takes no key press while it animates out, so its old handlers cannot run again", async () => {
		view = await render(<Overlay target="Moby Dick" />);
		await flush();
		expect(panel(slot)?.hasAttribute("inert")).toBe(false);
		await view.rerender(<Overlay target={null} />);
		expect(panel(slot)?.hasAttribute("inert")).toBe(true);
		await view.rerender(<Overlay target="Ulysses" />);
		expect(panel(slot)?.hasAttribute("inert")).toBe(false);
	});

	it("keeps what it showed last, not what it showed first", async () => {
		view = await render(<Overlay target="Moby Dick" />);
		await flush();
		await view.rerender(<Overlay target="Ulysses" />);
		await view.rerender(<Overlay target={null} />);
		expect(panel(slot)?.textContent).toContain("Ulysses");
		expect(panel(slot)?.textContent).not.toContain("Moby Dick");
	});

	it("shows the new content when it opens again", async () => {
		view = await render(<Overlay target="Moby Dick" />);
		await flush();
		await view.rerender(<Overlay target={null} />);
		await view.rerender(<Overlay target="Ulysses" />);
		expect(panel(slot)?.textContent).toContain("Ulysses");
		expect(panel(slot)?.textContent).not.toContain("Moby Dick");
	});

	it("follows its content while open", async () => {
		view = await render(<Overlay target="Moby Dick" />);
		await flush();
		await view.rerender(<Overlay target="Ulysses" />);
		expect(panel(slot)?.textContent).toContain("Ulysses");
	});
});

describe("a delete confirm closing (LESE-404)", () => {
	it("keeps its text and buttons while it animates out", async () => {
		const book = (target: string | null) => (
			<ConfirmDialog
				open={target !== null}
				onOpenChange={() => {}}
				title="Delete book?"
				description={target ? `"${target}" will be removed from your library.` : undefined}
				confirmLabel="Delete"
				destructive
			/>
		);
		view = await render(book("Moby Dick"));
		await flush();
		const before = panel("alert-dialog")?.innerHTML;
		await view.rerender(book(null));
		expect(panel("alert-dialog")?.getAttribute("data-state")).toBe("closed");
		expect(panel("alert-dialog")?.innerHTML).toBe(before?.replace(/"open"/g, '"closed"'));
	});

	it("keeps a collection delete's option and text while it animates out", async () => {
		const fantasy = {
			id: "c1",
			name: "Fantasy",
			seriesKey: null,
			bookCount: 2,
		} as CollectionWithCount;
		const confirm = (collection: CollectionWithCount | null) => (
			<CollectionDeleteConfirm collection={collection} onClose={() => {}} />
		);
		view = await render(confirm(fantasy));
		await flush();
		await view.rerender(confirm(null));
		const text = panel("alert-dialog")?.textContent ?? "";
		expect(text).toContain('"Fantasy" will be deleted.');
		expect(text).toContain("Also delete its 2 books");
	});
});
