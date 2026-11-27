import type { PluginListenerHandle } from "@capacitor/core";
import { Filesystem } from "@capacitor/filesystem";
import { extractEmbeddedUrl, isLikelyUrl, normalizeUrl } from "@lesefluss/book-import";
import { useRouter } from "@tanstack/react-router";
import type React from "react";
import { useEffect, useRef } from "react";
import { useImportStaging } from "../contexts/import-staging-context";
import {
	pickedFromShared,
	type SharedFile,
	subscribeShareIntent,
} from "../services/book-import/sources/share-intent";
import {
	pickedFromWebFile,
	subscribeLaunchedWebFiles,
	takeSharedWebFiles,
} from "../services/book-import/sources/web-share";
import { queryHooks } from "../services/db/hooks";
import { markShareReceived } from "../services/launch-intent";
import { isSerialUrl } from "../services/serial-scrapers";
import { log } from "../utils/log";
import { IS_WEB } from "../utils/platform";
import { importIncomingFiles } from "./import-incoming-files";
import { useToast } from "./toast";

/**
 * Listens for Android intents (ACTION_SEND share-sheet, ACTION_VIEW "Open
 * with"), or on the installed web app for opened and shared files, and routes
 * the payload to the appropriate import:
 *   - file payloads    → each cache copy through the picker's import, with its limits
 *   - URL-shaped text  → URL importer (fetch + Readability via catalog proxy)
 *   - anything else    → plain-text importer
 *
 * The effect subscribes exactly once on mount. Handlers that depend on
 * non-stable references (the toast callback, react-query mutation objects)
 * are read through a ref so the listener never needs to be torn down and
 * recreated — the native plugin uses a retain flag to deliver cold-start
 * share events to the first listener, so churning the listener would drop
 * those events or deliver them to a stale handler.
 */
const ShareIntentHandler: React.FC = () => {
	const importUrl = queryHooks.useImportBookFromUrl();
	const importSerial = queryHooks.useImportSerialFromUrl();
	const importText = queryHooks.useImportBookFromText();
	const importShared = queryHooks.useImportSharedFile();
	const { showToast } = useToast();
	const { stage } = useImportStaging();
	const history = useRouter().history;

	const handlersRef = useRef({
		importUrl,
		importSerial,
		importText,
		importShared,
		showToast,
		stage,
		history,
	});
	handlersRef.current = {
		importUrl,
		importSerial,
		importText,
		importShared,
		showToast,
		stage,
		history,
	};

	useEffect(() => {
		if (!IS_WEB) return;
		const importFiles = (files: File[]) =>
			importIncomingFiles(
				files.map((file) => ({
					name: file.name,
					toPicked: () => pickedFromWebFile(file),
					release: noop,
				})),
				() => handlersRef.current,
			);
		takeSharedWebFiles()
			.then(importFiles)
			.catch((err) => log.warn("share-intent", "shared files unreadable:", err));
		subscribeLaunchedWebFiles(importFiles);
	}, []);

	useEffect(() => {
		if (IS_WEB) return;

		let handle: PluginListenerHandle | null = null;
		let cancelled = false;

		(async () => {
			try {
				handle = await subscribeShareIntent((event) => {
					markShareReceived();
					const { importUrl, importSerial, importText, showToast, stage, history } =
						handlersRef.current;

					// Any incoming intent jumps to the library tab so the user sees
					// the import land. The library route handles the redirect from
					// onboarding / reader / settings tabs.
					// "/" only redirects onward, so a cold start replaces it: pushed on top,
					// the first back would land on "/" and be sent to the library again.
					if (history.location.pathname === "/") history.replace("/tabs/library");
					else if (!history.location.pathname.startsWith("/tabs/library")) {
						history.push("/tabs/library");
					}

					if (event.kind === "files") {
						importIncomingFiles(
							event.files.map((file) => ({
								name: file.fileName,
								toPicked: () => pickedFromShared(file),
								release: () => deleteCacheCopy(file),
							})),
							() => handlersRef.current,
						);
						if (event.skipped > 0) {
							showToast(
								event.skipped === 1
									? "One shared file wasn't imported: unreadable or past 20 files"
									: `${event.skipped} shared files weren't imported: unreadable or past 20 files`,
								"warning",
							);
						}
						return;
					}

					const trimmed = event.text.trim();
					if (!trimmed) return;
					const candidate = normalizeUrl(trimmed);

					if (isLikelyUrl(candidate)) {
						if (isSerialUrl(candidate)) {
							importSerial.mutate(
								{ url: candidate },
								{
									onSuccess: (s) => showToast(`Imported series: ${s.title}`),
									onError: () => showToast("Couldn't import shared series", "danger"),
								},
							);
							return;
						}
						importUrl
							.mutateAsync({ url: candidate })
							.then((staged) => {
								stage(staged);
								importUrl.reset();
							})
							.catch((err: Error) => {
								if (err.message === "TOO_LARGE") {
									showToast("Shared page too large", "warning");
								} else {
									showToast("Couldn't import shared link", "danger");
								}
							});
					} else {
						// Mixed text like "Article title https://share.google/xyz" — extract
						// the embedded URL and import the article rather than the raw text.
						const embeddedUrl = extractEmbeddedUrl(trimmed);
						if (embeddedUrl) {
							if (isSerialUrl(embeddedUrl)) {
								importSerial.mutate(
									{ url: embeddedUrl },
									{
										onSuccess: (s) => showToast(`Imported series: ${s.title}`),
										onError: () => showToast("Couldn't import shared series", "danger"),
									},
								);
							} else {
								importUrl
									.mutateAsync({ url: embeddedUrl })
									.then((staged) => {
										stage(staged);
										importUrl.reset();
									})
									.catch((err: Error) => {
										if (err.message === "TOO_LARGE") {
											showToast("Shared page too large", "warning");
										} else {
											showToast("Couldn't import shared link", "danger");
										}
									});
							}
						} else {
							importText
								.mutateAsync({
									text: trimmed,
									hint: event.subject ? { title: event.subject } : undefined,
								})
								.then((staged) => {
									stage(staged);
									importText.reset();
								})
								.catch(() => showToast("Couldn't import shared text", "danger"));
						}
					}
				});
			} catch (err) {
				log.warn("share-intent", "subscribe failed:", err);
			}
			// The component unmounted while we were awaiting the subscription.
			if (cancelled) handle?.remove();
		})();

		return () => {
			cancelled = true;
			handle?.remove();
		};
	}, []);

	return null;
};

const noop = () => {};

function deleteCacheCopy(file: SharedFile): void {
	if (file.tooLarge) return;
	Filesystem.deleteFile({ path: file.path }).catch((err) =>
		log.warn("share-intent", "deleteFile failed:", err),
	);
}

export default ShareIntentHandler;
