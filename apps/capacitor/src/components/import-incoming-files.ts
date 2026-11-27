import { importErrorMessage } from "../pages/library/import-errors";
import type { StagedImport } from "../services/book-import";
import type { PickedFile } from "../services/book-import/sources/file-picker";

export type IncomingFile = {
	name: string;
	toPicked: () => PickedFile;
	/** Gives up the handed-over copy, once the import failed or its staged entry is gone. */
	release: () => void;
};

export type IncomingDeps = {
	importShared: { mutateAsync(file: PickedFile): Promise<StagedImport>; reset(): void };
	showToast: (message: string, color?: "warning") => void;
	stage: (staged: StagedImport) => void;
};

let queue: Promise<void> = Promise.resolve();

/**
 * Imports one file at a time, across shares too: a share of 20 large books
 * parsed at once would hold them all in memory together, and each would pass
 * the free-space check against the same space.
 */
export function importIncomingFiles(
	files: IncomingFile[],
	deps: () => IncomingDeps,
): Promise<void> {
	queue = queue.then(async () => {
		for (const file of files) await importOne(file, deps());
	});
	return queue;
}

async function importOne(file: IncomingFile, { importShared, showToast, stage }: IncomingDeps) {
	// The incoming copy outlives the parse deliberately, and is released when the
	// staged entry leaves the confirm queue: deleting it here would leave the
	// open confirm sheet without its file.
	try {
		const staged = await importShared.mutateAsync(file.toPicked());
		stage({
			...staged,
			cleanup: () => {
				staged.cleanup?.();
				file.release();
			},
		});
		importShared.reset();
	} catch (err) {
		showToast(`${file.name}: ${importErrorMessage(err)}`, "warning");
		file.release();
	}
}
