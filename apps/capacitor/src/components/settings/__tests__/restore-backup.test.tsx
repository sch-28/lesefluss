import { describe, expect, it, vi } from "vitest";
import type { RestoreJob, RestorePreview, RestoreSummary } from "@/services/backup/restore";
import { click, render } from "../../../test/render";
import { RestoreBackup } from "../restore-backup";

const state = vi.hoisted(() => ({ job: { status: "idle" } as RestoreJob }));
const runRestore = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/components/toast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("@/services/backup/restore", () => ({
	useRestoreJob: () => state.job,
	openBackupFile: vi.fn(),
	pickBackupFile: vi.fn(),
	resetRestore: vi.fn(),
	runRestore,
}));

const preview: RestorePreview = {
	fileName: "lesefluss-backup.zip",
	bytes: 2048,
	exportedAt: Date.UTC(2026, 10, 19),
	books: 3,
	newBooks: 2,
	highlights: 7,
	sessions: 12,
};

const summary = (over: Partial<RestoreSummary> = {}): RestoreSummary => ({
	fileName: "lesefluss-backup.zip",
	booksAdded: 0,
	chaptersAdded: 0,
	booksSkipped: 0,
	booksUpdated: 0,
	positionsUpdated: 0,
	highlightsAdded: 0,
	highlightsUpdated: 0,
	glossaryAdded: 0,
	glossaryUpdated: 0,
	sessionsAdded: 0,
	sessionsUpdated: 0,
	otherRestored: 0,
	settingsRestored: false,
	keptNewer: 0,
	deletedHere: 0,
	heldBack: 0,
	rejected: 0,
	imagesFailed: 0,
	originalsRestored: 0,
	originalsFailed: 0,
	originalsNotKept: 0,
	heldBackTitles: [],
	approximateTitles: [],
	originalsFailedTitles: [],
	...over,
});

const rows = (el: Element | null) =>
	[...(el?.querySelectorAll("dt") ?? [])].map(
		(dt) => `${dt.textContent}: ${dt.nextSibling?.textContent}`,
	);

describe("RestoreBackup", () => {
	it("confirms with the backup's counts and says nothing is removed", async () => {
		state.job = { status: "picked", preview };
		const scrollIntoView = vi
			.spyOn(Element.prototype, "scrollIntoView")
			.mockImplementation(() => {});
		const view = await render(<RestoreBackup />);
		expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", behavior: "smooth" });
		expect(rows(view.container.querySelector("[data-testid=restore-preview]"))).toEqual([
			"Books in the backup: 3",
			"New to this library: 2",
			"Highlights: 7",
			"Reading sessions: 12",
		]);
		expect(view.text()).toContain("This adds and updates. Nothing is removed.");
		expect(view.text()).toContain("Books deleted here are skipped.");
		expect(view.text()).toContain("The backup's settings are adopted");
		await click(view.getButton("Restore"));
		expect(runRestore).toHaveBeenCalledTimes(1);
		view.unmount();
		scrollIntoView.mockRestore();
	});

	it("leaves out the preview rows the backup has none of", async () => {
		state.job = { status: "picked", preview: { ...preview, newBooks: 0, highlights: 0 } };
		const view = await render(<RestoreBackup />);
		expect(rows(view.container.querySelector("[data-testid=restore-preview]"))).toEqual([
			"Books in the backup: 3",
			"Reading sessions: 12",
		]);
		view.unmount();
	});

	it("sums up only what changed, books deleted here and settings included", async () => {
		state.job = {
			status: "done",
			summary: summary({
				booksAdded: 2,
				glossaryAdded: 1,
				keptNewer: 3,
				deletedHere: 1,
				booksSkipped: 1,
				settingsRestored: true,
			}),
		};
		const view = await render(<RestoreBackup />);
		expect(rows(view.container.querySelector("[data-testid=restore-summary]"))).toEqual([
			"Books added: 2",
			"Glossary entries added: 1",
			"Kept because newer here: 3",
			"Deleted here, not restored: 1",
			"Damaged in the backup, skipped: 1",
		]);
		expect(view.text()).toContain("Settings restored from the backup.");
		expect(view.text()).not.toContain("already had everything");
		view.unmount();
	});

	it("names what the restore could not bring back, each book held back or placed near its words by title, and why web keeps no originals", async () => {
		state.job = {
			status: "done",
			summary: summary({
				booksAdded: 1,
				originalsRestored: 2,
				heldBack: 1,
				heldBackTitles: ["Dune"],
				approximateTitles: ["Emma"],
				rejected: 4,
				imagesFailed: 3,
				originalsFailed: 1,
				originalsFailedTitles: ["Atlas"],
				originalsNotKept: 2,
			}),
		};
		const view = await render(<RestoreBackup />);
		expect(rows(view.container.querySelector("[data-testid=restore-summary]"))).toEqual([
			"Books added: 1",
			"Original files restored: 2",
			"Books at another version here, not restored: 1",
			"Invalid items in the backup, skipped: 4",
			"Pictures not restored: 3",
			"Original files not restored: 1",
		]);
		expect(view.text()).toContain("so they stay in the backup.");
		expect(view.container.querySelector("[data-testid=restore-held-back]")?.textContent).toContain(
			"the text this library holds of them: Dune.",
		);
		expect(
			view.container.querySelector("[data-testid=restore-approximate]")?.textContent,
		).toContain("another text of Emma.");
		expect(
			view.container.querySelector("[data-testid=restore-originals-failed]")?.textContent,
		).toContain("Original files not restored: Atlas.");
		view.unmount();
	});

	it("says so when the library already had everything", async () => {
		state.job = { status: "done", summary: summary() };
		const view = await render(<RestoreBackup />);
		expect(view.text()).toContain("This library already had everything in the backup.");
		view.unmount();
	});
});
