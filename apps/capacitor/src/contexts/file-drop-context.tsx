import { useRouter } from "@tanstack/react-router";
import type React from "react";
import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { carries, FILES_DRAG_TYPE } from "../components/collections/drag-data";
import { toast } from "../components/toast";
import { ALERT_SUPPRESSED, ERROR_TOASTS } from "../pages/library/import-errors";
import { parsePickedFile } from "../services/book-import";
import { pickedFromWebFile } from "../services/book-import/sources/web-share";
import { IS_DESKTOP } from "../utils/platform";
import { useImportStaging } from "./import-staging-context";

export type FileDropProgress = {
	/** 1-based place of the file being imported among this run's files. */
	position: number;
	total: number;
	/** 0–100; 0 while there is no percentage yet. */
	progress: number;
	/** The current file is copied in as a page file, not read whole. */
	isLarge: boolean;
};

type FileDrop = {
	/** Null while no dropped file is importing. */
	running: FileDropProgress | null;
	/** Queues files for import; into `collectionId` when given, else the open collection. */
	importFiles: (files: File[], collectionId?: string) => void;
	/** Stops the current file and every queued one; files already imported stay. */
	cancel: () => void;
};

const FileDropContext = createContext<FileDrop | null>(null);

type Queued = { file: File; collectionId?: string };

function openCollectionId(search: unknown): string | undefined {
	const collection = (search as { collection?: unknown } | null)?.collection;
	return typeof collection === "string" ? collection : undefined;
}

function showImportError(file: File, err: unknown): void {
	const code = err instanceof Error ? err.message : "";
	if (code === "CANCELLED") return;
	const entry = ERROR_TOASTS[code];
	if (entry) {
		const text = `${file.name}: ${entry.msg}`;
		if (entry.color === "danger") toast.error(text);
		else toast.warning(text);
		return;
	}
	if (!ALERT_SUPPRESSED.has(code)) toast.error(`Couldn't import ${file.name}`);
}

/**
 * Imports files dropped onto the desktop window (LESE-126.6), one at a time,
 * into the Add book queue. At the root beside the staging queue, because staging
 * navigates to the Add book page while later files are still importing.
 */
export const FileDropProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
	const { stage } = useImportStaging();
	const router = useRouter();
	const [running, setRunning] = useState<FileDropProgress | null>(null);
	const queue = useRef<Queued[]>([]);
	const isRunning = useRef(false);
	const controller = useRef<AbortController | null>(null);
	const started = useRef(0);

	const run = useCallback(async () => {
		if (isRunning.current) return;
		isRunning.current = true;
		started.current = 0;
		const abort = new AbortController();
		controller.current = abort;
		for (let next = queue.current.shift(); next; next = queue.current.shift()) {
			if (abort.signal.aborted) break;
			const { file, collectionId } = next;
			started.current += 1;
			const total = started.current + queue.current.length;
			setRunning({ position: started.current, total, progress: 0, isLarge: false });
			try {
				const staged = await parsePickedFile(pickedFromWebFile(file), {
					signal: abort.signal,
					onProgress: (progress) => setRunning((r) => (r ? { ...r, progress } : r)),
					onStored: () => setRunning((r) => (r ? { ...r, isLarge: true } : r)),
				});
				stage(collectionId ? { ...staged, targetCollectionId: collectionId } : staged);
			} catch (err) {
				showImportError(file, err);
			}
		}
		queue.current = [];
		controller.current = null;
		isRunning.current = false;
		setRunning(null);
	}, [stage]);

	const importFiles = useCallback(
		(files: File[], collectionId?: string) => {
			if (files.length === 0) return;
			const target = collectionId ?? openCollectionId(router.state.location.search);
			queue.current.push(...files.map((file) => ({ file, collectionId: target })));
			if (isRunning.current) {
				setRunning((r) => (r ? { ...r, total: started.current + queue.current.length } : r));
				return;
			}
			void run();
		},
		[router, run],
	);

	const cancel = useCallback(() => {
		queue.current = [];
		controller.current?.abort();
	}, []);

	useEffect(() => {
		if (!IS_DESKTOP) return;
		// A file dropped where nothing takes it would load it in place of the app.
		const refuse = (e: DragEvent) => {
			if (e.defaultPrevented || !e.dataTransfer || !carries(e.dataTransfer, FILES_DRAG_TYPE))
				return;
			e.preventDefault();
			e.dataTransfer.dropEffect = "none";
		};
		window.addEventListener("dragover", refuse);
		window.addEventListener("drop", refuse);
		return () => {
			window.removeEventListener("dragover", refuse);
			window.removeEventListener("drop", refuse);
		};
	}, []);

	const value = useMemo(() => ({ running, importFiles, cancel }), [running, importFiles, cancel]);
	return <FileDropContext.Provider value={value}>{children}</FileDropContext.Provider>;
};

export function useFileDrop(): FileDrop | null {
	return useContext(FileDropContext);
}
