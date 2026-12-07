/**
 * BookSyncContext - owns active-book tracking and device position sync.
 *
 * Responsibilities:
 *  - Track which book is currently on the device (activeBookId)
 *  - Sync position from the device on every BLE connect (device is authoritative)
 *  - Push position to the device from the in-app reader
 *  - Orchestrate the full book-transfer flow (upload + mark isActive in DB)
 */

import { BleClient } from "@capacitor-community/bluetooth-le";
import { multibook } from "@lesefluss/ble-config";
import { FIRST_CONTENT_REV, tokenizerVersionOf, WordIndex, wordPos } from "@lesefluss/core";
import type React from "react";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { requestSyncPush, writeOutsidePosition } from "../pages/reader/position-write";
import { ble } from "../services/ble";
import { createBleAdapter } from "../services/ble-transport";
import { holdBookText } from "../services/book-text-holds";
import { bookKeys } from "../services/db/hooks/query-keys";
import { queries } from "../services/db/queries";
import type { Book } from "../services/db/schema";
import { MULTI_BOOK_DESCRIPTOR_ID, multiBookDescriptor } from "../services/devices";
import { computeOnDeviceHash, type DeviceCategory } from "../services/devices/hash";
import { multiBookWordExchange } from "../services/devices/multi-book/word-exchange";
import { linkSingleBook, readSingleBookLinks } from "../services/devices/single-book/book-links";
import { heldByteToCurrentWord } from "../services/devices/single-book/held-revision";
import { resolveSingleBookSyncTarget } from "../services/devices/single-book/sync-target";
import { queryClient } from "../services/query-client";
import { buildDeviceUpload, rsvpStreamVersionFor } from "../services/rsvp-format/device-upload";
import { log } from "../utils/log";
import { useBLE } from "./ble-context";
import { useDeviceLibrary } from "./device-library-context";

const positionNotifyDecoder = new TextDecoder("utf-8");

const DISCONNECTED_DEVICE_ACTIVE_HASH = "";

interface BookSyncContextType {
	/** ID (8-char hex) of the book currently marked as active (on device), or null. */
	activeBookId: string | null;
	/** Last byte-offset read from the device, or null if not yet synced. */
	devicePosition: number | null;

	/** Read Position characteristic → update active book position in DB. */
	syncPosition: () => Promise<void>;
	/** Write a byte offset to the device (in-app reader). */
	pushPosition: (bookId: string, position: number) => Promise<void>;

	/**
	 * Upload a book to the device:
	 *  1. Fetch content from DB
	 *  2. Run the chunked BLE transfer
	 *  3. Mark book as isActive in DB, clear other active books
	 *
	 * @param bookId    ID (8-char hex) of the book to transfer
	 * @param onProgress  Called with 0-100 during transfer
	 */
	transferBook: (
		bookId: string,
		onProgress?: (pct: number) => void,
		category?: DeviceCategory,
	) => Promise<void>;

	/** True while a file transfer is in progress. */
	isTransferring: boolean;
	/** 0-100 progress of the current transfer, or null when idle. */
	transferProgress: number | null;
	/** Error message from the last failed operation, or null. */
	error: string | null;
	clearError: () => void;
	/**
	 * Subscribe to device-driven position updates. Fires after the device
	 * notifies a position that's ahead of the app, so consumers (like the
	 * reader page) can move their UI in real time. Returns an unsubscribe.
	 */
	/** `updatedAt` is the revision the device's position was written with. */
	onDevicePositionUpdate: (
		cb: (bookId: string, wordPosition: number, updatedAt: number) => void,
	) => () => void;
}

const BookSyncContext = createContext<BookSyncContextType | undefined>(undefined);

export const useBookSync = () => {
	const ctx = useContext(BookSyncContext);
	if (!ctx) throw new Error("useBookSync must be used within BookSyncProvider");
	return ctx;
};

interface Props {
	children: ReactNode;
}

/** The book a multi-book device reports, with its word as the app counts it. */
type DeviceHeldBook = { bookId: string; category: DeviceCategory; deviceWord: number };

// A catch-up whose transfer keeps failing stops re-sending the whole book on every connect.
const MAX_CATCH_UP_SENDS = 3;
const CATCH_UP_GAVE_UP =
	"The book on your device is an older version and couldn't be updated. Send the book to the device again.";

export const BookSyncProvider: React.FC<Props> = ({ children }) => {
	const { isConnected, onConnected, connectedDescriptorId, connectedDevice } = useBLE();
	const { snapshot: deviceLibrarySnapshot, refresh: refreshDeviceLibrary } = useDeviceLibrary();
	const deviceActiveHash =
		deviceLibrarySnapshot.kind === "multi"
			? deviceLibrarySnapshot.activeHash
			: DISCONNECTED_DEVICE_ACTIVE_HASH;

	const [activeBookId, setActiveBookId] = useState<string | null>(null);
	const [devicePosition, setDevicePosition] = useState<number | null>(null);
	const [isTransferring, setIsTransferring] = useState(false);
	const [transferProgress, setTransferProgress] = useState<number | null>(null);
	const [error, setError] = useState<string | null>(null);

	// Keep a ref in sync with state so callbacks can read the latest value
	// without being stale closures (avoids re-registering onConnected every render).
	const activeBookIdRef = useRef<string | null>(null);

	// Avoid double-running the initial load
	const loadedRef = useRef(false);

	// Helper: update both state and ref together
	const updateActiveBookId = useCallback((id: string | null) => {
		activeBookIdRef.current = id;
		setActiveBookId(id);
	}, []);

	// Load the current active book from the DB once it's ready
	useEffect(() => {
		if (loadedRef.current) return;
		loadedRef.current = true;

		queries.getAllBooks().then((allBooks) => {
			const active = allBooks.find((b) => b.isActive);
			updateActiveBookId(active?.id ?? null);
		});
	}, [updateActiveBookId]);

	// ------------------------------------------------------------------
	// Position sync
	// ------------------------------------------------------------------

	// Snapshot of the device library read through a ref so applyDevicePosition's
	// identity stays stable across library refreshes. Without this the notify
	// subscription effect would churn (stop+start) every time the snapshot
	// changes, e.g. during a library stream or post-upload refresh.
	const deviceLibrarySnapshotRef = useRef(deviceLibrarySnapshot);
	useEffect(() => {
		deviceLibrarySnapshotRef.current = deviceLibrarySnapshot;
	}, [deviceLibrarySnapshot]);

	const wordExchangeFor = useCallback(async (deviceId: string, book: Book, hash: string) => {
		const snapshot = deviceLibrarySnapshotRef.current;
		const deviceWords =
			snapshot.kind === "multi"
				? (snapshot.library.find((e) => e.hash === hash)?.words ?? null)
				: null;
		let sent = await queries.getDeviceBookRevision(deviceId, book.id);
		// A book sent before rows were kept is still the only text there is while
		// at rev 1; recording it now lets a later intake keep the maps for it.
		if (!sent && book.contentRev === FIRST_CONTENT_REV) {
			await queries.recordMultiBookRevision(deviceId, book.id, FIRST_CONTENT_REV, null);
			sent = await queries.getDeviceBookRevision(deviceId, book.id);
		}
		const exchange = multiBookWordExchange(sent, book, deviceWords);
		if (!exchange) {
			log.warn(
				"booksync",
				`multibook: device holds revision ${sent?.contentRev ?? "unknown"} of ${book.id}, app ${book.contentRev}, with no way to map its words; send the book again to sync its position`,
			);
		}
		return exchange;
	}, []);

	// Listeners for device-driven position updates. Reader page subscribes so
	// it can move the currently displayed word in real time.
	type DevicePositionListener = (bookId: string, wordPosition: number, updatedAt: number) => void;
	const devicePositionListenersRef = useRef<Set<DevicePositionListener>>(new Set());
	const onDevicePositionUpdate = useCallback((cb: DevicePositionListener) => {
		devicePositionListenersRef.current.add(cb);
		return () => {
			devicePositionListenersRef.current.delete(cb);
		};
	}, []);
	const notifyDevicePosition = useCallback((bookId: string, word: number, updatedAt: number) => {
		for (const cb of devicePositionListenersRef.current) {
			try {
				cb(bookId, word, updatedAt);
			} catch (err) {
				log.warn("booksync", "device position listener threw:", err);
			}
		}
	}, []);

	const saveDevicePosition = useCallback(
		async (bookId: string, word: number) => {
			const write = await writeOutsidePosition(queryClient, bookId, word, { fromDevice: true });
			if (write.kind !== "written") return;
			notifyDevicePosition(bookId, word, write.stamp);
			// The device records no sessions, so its progress is the only sign of a real sitting.
			await queries.markFirstSitting(bookId, write.readAt);
			// The device shows one word at a time, as RSVP does: its last word is the end read.
			const book = await queries.getBook(bookId);
			if (book && book.wordCount > 0 && word >= book.wordCount - 1) {
				if (await queries.markBookFinished(bookId, write.readAt)) {
					void queryClient.invalidateQueries({ queryKey: bookKeys.all, exact: true });
					requestSyncPush();
				}
			}
		},
		[notifyDevicePosition],
	);

	// Echo guard. After the app pushes a position to the device, the device
	// echoes it back via its save→notify path. Without this, the echo trips
	// the "device ahead" branch (small scale-rounding diff) or the helper
	// double-fires on a position the app already knows. A blanket tolerance
	// would also swallow legit 1-2 word device-side advances; time-windowing
	// it to the most recent push fixes both.
	const lastPushRef = useRef<{ hash: string; wordIndex: number; ms: number } | null>(null);
	const ECHO_WINDOW_MS = 1500;
	const ECHO_TOLERANCE = 2;

	// Resolve a device-reported (hash, wordIndex) against the local DB. Pushes
	// the app position back to the device when the app is genuinely ahead.
	// Resolves to the device's book and word in app terms once both are known.
	const applyDevicePosition = useCallback(
		async (deviceHash: string, devicePosRaw: number): Promise<DeviceHeldBook | null> => {
			if (!deviceHash) return null;
			if (!Number.isFinite(devicePosRaw) || devicePosRaw < 0) return null;
			if (connectedDescriptorId !== MULTI_BOOK_DESCRIPTOR_ID || !connectedDevice?.deviceId) {
				return null;
			}
			// Drop the echo of our own recent push so it doesn't trip either
			// branch. Match on hash + nearby word within a short window.
			const recentPush = lastPushRef.current;
			if (
				recentPush &&
				recentPush.hash === deviceHash &&
				Date.now() - recentPush.ms < ECHO_WINDOW_MS &&
				Math.abs(devicePosRaw - recentPush.wordIndex) <= ECHO_TOLERANCE
			) {
				return null;
			}
			const allBooks = await queries.getBooks();
			const matchedBook = allBooks.find((b) => {
				const bookHash = computeOnDeviceHash(b.id, "book");
				const articleHash = computeOnDeviceHash(b.id, "article");
				return bookHash === deviceHash || articleHash === deviceHash;
			});
			if (!matchedBook) return null;
			const exchange = await wordExchangeFor(connectedDevice.deviceId, matchedBook, deviceHash);
			if (!exchange) return null;

			const devicePosAsApp = wordPos(exchange.toApp(devicePosRaw));
			const appPos = matchedBook.wordPosition;
			if (devicePosAsApp > appPos) {
				log(
					"booksync",
					`multibook: device ahead (deviceWord=${devicePosRaw} appWord=${devicePosAsApp} > ${appPos}), saving`,
				);
				await saveDevicePosition(matchedBook.id, devicePosAsApp);
			} else if (appPos > devicePosAsApp + ECHO_TOLERANCE) {
				const adapter = createBleAdapter(multiBookDescriptor, connectedDevice.deviceId);
				const scaledOut = exchange.toDevice(appPos);
				await adapter.write("position", { hash: deviceHash, wordIndex: wordPos(scaledOut) });
				lastPushRef.current = {
					hash: deviceHash,
					wordIndex: scaledOut,
					ms: Date.now(),
				};
				log(
					"booksync",
					`multibook: app ahead (${appPos} > appView=${devicePosAsApp}), pushed deviceWord=${scaledOut}`,
				);
			}
			const category: DeviceCategory =
				computeOnDeviceHash(matchedBook.id, "book") === deviceHash ? "book" : "article";
			return { bookId: matchedBook.id, category, deviceWord: devicePosAsApp };
		},
		[connectedDescriptorId, connectedDevice?.deviceId, saveDevicePosition, wordExchangeFor],
	);

	// Set below; the catch-up re-sends a book through the same transfer as the UI.
	const transferBookRef = useRef<(bookId: string, category?: DeviceCategory) => Promise<void>>(
		async () => {},
	);
	const failedCatchUpsRef = useRef(new Map<string, number>());

	/** Replaces an older text on the single-book device by revision `contentRev`, giving up after a few failed sends. */
	const sendCurrentText = useCallback(
		async (deviceId: string, bookId: string, contentRev: number): Promise<void> => {
			const key = `${deviceId} ${bookId} ${contentRev}`;
			const failures = failedCatchUpsRef.current.get(key) ?? 0;
			if (failures >= MAX_CATCH_UP_SENDS) {
				setError(CATCH_UP_GAVE_UP);
				return;
			}
			await transferBookRef.current(bookId);
			if ((await queries.getDeviceRev(deviceId, bookId)) === contentRev) {
				failedCatchUpsRef.current.delete(key);
				return;
			}
			failedCatchUpsRef.current.set(key, failures + 1);
			log.warn("booksync", `sending revision ${contentRev} of ${bookId} failed (${failures + 1})`);
			if (failures + 1 >= MAX_CATCH_UP_SENDS) setError(CATCH_UP_GAVE_UP);
		},
		[],
	);

	/**
	 * The single-book device still holds an older revision of `bookId` than the
	 * app: its byte offset counts that text. Maps the offset onto the current
	 * revision, keeps it when it is ahead, then sends the current text so the
	 * device continues on the same word. False when the device holds the
	 * current revision and the plain sync applies. The caller holds the book's text.
	 */
	const catchUpDeviceRevision = useCallback(
		async (deviceId: string, bookId: string): Promise<boolean> => {
			const [book, deviceRev] = await Promise.all([
				queries.getBook(bookId),
				queries.getDeviceRev(deviceId, bookId),
			]);
			if (!book || deviceRev === null || deviceRev >= book.contentRev) return false;
			const sent = await queries.getDeviceBookRevision(deviceId, bookId);
			if (!sent) return false;
			const result = await ble.readPosition();
			if (!result.success || result.data == null) {
				log.warn("booksync", "readPosition failed:", result.error);
				return true;
			}
			const word = heldByteToCurrentWord(sent, book.contentRev, result.data);
			// Unmappable, the device's progress is lost but the re-send ends its stale text.
			if (word === null) {
				log.warn(
					"booksync",
					`device holds revision ${sent.contentRev} of ${bookId} but its offsets cannot be mapped to revision ${book.contentRev}; sending the current text at the app's position`,
				);
			} else if (word > book.wordPosition) {
				await saveDevicePosition(bookId, word);
			}
			log(
				"booksync",
				`device holds revision ${sent.contentRev} of ${bookId}, app ${book.contentRev}: device word ${word}, sending the current text`,
			);
			await sendCurrentText(deviceId, bookId, book.contentRev);
			return true;
		},
		[saveDevicePosition, sendCurrentText],
	);

	/** A copy written in another word-list stream than its book now gets is sent again, once no device progress can be lost. */
	const resendInCurrentStream = useCallback(async (deviceId: string, held: DeviceHeldBook) => {
		const book = await queries.getBook(held.bookId);
		if (!book) return;
		const expected = rsvpStreamVersionFor(tokenizerVersionOf(book.tokenizerVersion));
		const sent = (await queries.getDeviceStreamVersion(deviceId, book.id)) ?? 1;
		if (sent === expected) return;
		// The upload seeds the device with the app's word, so the device's own word must be in first.
		if (book.wordPosition < held.deviceWord) {
			log.warn(
				"booksync",
				`multibook: ${book.id} is in stream ${sent} on the device, not ${expected}, but its word ${held.deviceWord} is not saved yet; not sending it again`,
			);
			return;
		}
		log(
			"booksync",
			`multibook: ${book.id} is in stream ${sent} on the device, not ${expected}; sending it again`,
		);
		await transferBookRef.current(book.id, held.category);
	}, []);

	const syncPosition = useCallback(async () => {
		if (!isConnected) return;

		// Multi-book devices have their own per-book position model. Branch
		// early; the rest of this function is single-book esp32 logic.
		if (connectedDescriptorId === MULTI_BOOK_DESCRIPTOR_ID && connectedDevice?.deviceId) {
			const adapter = createBleAdapter(multiBookDescriptor, connectedDevice.deviceId);
			const posRes = await adapter.read("position");
			if (!posRes.success || !posRes.data) {
				log.warn("booksync", "multibook readPosition failed:", posRes.error);
				return;
			}
			const { hash: deviceHash, wordIndex: devicePos } = posRes.data;
			const held = await applyDevicePosition(deviceHash, devicePos as number);
			if (held) await resendInCurrentStream(connectedDevice.deviceId, held);
			return;
		}

		const storageResult = await ble.readStorage();
		if (!storageResult.success) {
			log.warn("booksync", "readStorage failed:", storageResult.error);
			return;
		}
		const deviceBook = {
			hash: storageResult.data?.book_hash ?? "",
			title: storageResult.data?.title,
		};
		const libraryBooks = await queries.getAllBooks();
		const target = resolveSingleBookSyncTarget(
			deviceBook,
			activeBookIdRef.current,
			libraryBooks,
			readSingleBookLinks(),
		);
		if (target.kind !== "sync") {
			if (target.kind === "unknown") {
				log.warn(
					"booksync",
					`device holds book "${target.deviceHash}" (title ${JSON.stringify(deviceBook.title ?? null)}), which matches no single book in this library; send the book again to sync its position`,
				);
			}
			if (target.staleActiveId != null) {
				await queries.updateBook(target.staleActiveId, { isActive: false }, Date.now(), {
					isDeviceLocal: true,
				});
				updateActiveBookId(null);
			}
			return;
		}
		if (target.matchedByTitle) {
			log(
				"booksync",
				`device book ${deviceBook.hash} matched library book ${target.bookId} by title, linked`,
			);
			linkSingleBook(deviceBook.hash, target.bookId);
		}
		if (target.restored) {
			log("booksync", `device holds library book ${target.bookId}, marking it active`);
			await queries.setActiveBook(target.bookId);
			updateActiveBookId(target.bookId);
		}

		// An intake between reading the device's offset and saving it would count it in the wrong revision.
		const release = holdBookText(target.bookId);
		try {
			const deviceId = connectedDevice?.deviceId;
			if (deviceId && (await queries.getDeviceRev(deviceId, target.bookId)) === null) {
				const unrecorded = await queries.getBook(target.bookId);
				// Which revision it holds is unknown, so its offset may count another text than the current one.
				if (unrecorded && unrecorded.contentRev > FIRST_CONTENT_REV) {
					log(
						"booksync",
						`no record of the revision of ${target.bookId} on the device; sending the current text at the app's position`,
					);
					await sendCurrentText(deviceId, target.bookId, unrecorded.contentRev);
					return;
				}
				if (unrecorded)
					await queries.recordDeviceBookRevision(deviceId, target.bookId, unrecorded.contentRev);
			}
			if (deviceId && (await catchUpDeviceRevision(deviceId, target.bookId))) return;

			const result = await ble.readPosition();
			if (!result.success || result.data == null) {
				log.warn("booksync", "readPosition failed:", result.error);
				return;
			}

			const devicePos = result.data;

			// Resolve conflict: take whichever position is further ahead.
			// This handles the case where the user read on the app since the last
			// device session - we don't want the device to clobber app progress.
			let winner = devicePos;
			const bookId = target.bookId;

			// BookSyncContext owns the BLE byte ↔ word conversion (ADR-0002).
			// Convert app's canonical word position to bytes at the codec
			// boundary so the single-book esp32 (byte protocol) can compare.
			const book = await queries.getBook(bookId);
			const idx = await queries.loadBookWordIndex(bookId).catch((err) => {
				log.warn("booksync", "loadBookWordIndex failed during device sync:", err);
				return null;
			});
			const appPos =
				book && idx && idx.wordCount > 0
					? idx.byteOf(wordPos(Math.min(Math.max(book.wordPosition, 0), idx.wordCount - 1)))
					: 0;

			if (appPos > devicePos) {
				winner = appPos;
				await ble.writePosition(appPos);
				log("booksync", `app ahead (${appPos} > ${devicePos}), pushed to device`);
			} else if (devicePos > appPos) {
				if (!idx) {
					log.warn("booksync", "device ahead but no WordIndex; cannot persist");
				} else {
					const word = idx.wordOf(devicePos);
					log("booksync", `device ahead (${devicePos} > ${appPos}), saving`);
					await saveDevicePosition(bookId, word);
				}
			}

			setDevicePosition(winner);
		} finally {
			release();
		}
	}, [
		isConnected,
		updateActiveBookId,
		connectedDescriptorId,
		connectedDevice?.deviceId,
		applyDevicePosition,
		resendInCurrentStream,
		saveDevicePosition,
		catchUpDeviceRevision,
		sendCurrentText,
	]); // activeBookId intentionally omitted - read via ref

	const pushPosition = useCallback(
		async (bookId: string, word: number) => {
			if (!isConnected) {
				log("booksync", "pushPosition skipped: not connected");
				return;
			}

			if (connectedDescriptorId === MULTI_BOOK_DESCRIPTOR_ID && connectedDevice?.deviceId) {
				if (!deviceActiveHash) {
					log("booksync", "multibook pushPosition skipped: no active hash in snapshot");
					return;
				}
				const candidates = [
					computeOnDeviceHash(bookId, "book"),
					computeOnDeviceHash(bookId, "article"),
				];
				const matchedHash = candidates.find((h) => h === deviceActiveHash);
				if (!matchedHash) {
					log(
						"booksync",
						`multibook pushPosition skipped: device active=${deviceActiveHash}, ` +
							`candidates=${candidates.join(",")}`,
					);
					return;
				}
				const book = await queries.getBook(bookId);
				if (!book) {
					log("booksync", "multibook pushPosition: book not in DB");
					return;
				}
				const exchange = await wordExchangeFor(connectedDevice.deviceId, book, matchedHash);
				if (!exchange) return;
				const adapter = createBleAdapter(multiBookDescriptor, connectedDevice.deviceId);
				const scaledWord = wordPos(exchange.toDevice(book.wordPosition));
				const write = await adapter.write("position", {
					hash: matchedHash,
					wordIndex: scaledWord,
				});
				if (!write.success) {
					log.warn("booksync", "multibook writePosition failed:", write.error);
				} else {
					lastPushRef.current = {
						hash: matchedHash,
						wordIndex: scaledWord,
						ms: Date.now(),
					};
					log(
						"booksync",
						`multibook pushPosition ok: appWord=${book.wordPosition} deviceWord=${scaledWord} hash=${matchedHash}`,
					);
				}
				return;
			}

			// Its offsets count an older text until the next connect sends the current one.
			const [book, deviceRev] = await Promise.all([
				queries.getBook(bookId),
				connectedDevice?.deviceId ? queries.getDeviceRev(connectedDevice.deviceId, bookId) : null,
			]);
			const isUnrecorded = deviceRev === null && (book?.contentRev ?? 0) > FIRST_CONTENT_REV;
			if (book && (isUnrecorded || (deviceRev !== null && deviceRev < book.contentRev))) {
				log(
					"booksync",
					`single-book pushPosition skipped: device holds an older or unknown revision of ${bookId}`,
				);
				return;
			}
			// Single-book ESP32 protocol is byte-typed. Convert word to byte
			// here. Skip the write entirely when no WordIndex; writing 0
			// would yank the device to the start of the book and clobber
			// the local devicePosition mirror.
			const idx = await queries.loadBookWordIndex(bookId).catch((err) => {
				log.warn("booksync", "loadBookWordIndex failed during pushPosition:", err);
				return null;
			});
			if (!idx || idx.wordCount === 0) {
				log("booksync", `single-book pushPosition skipped: no WordIndex for ${bookId}`);
				return;
			}
			const clamped = Math.max(0, Math.min(idx.wordCount - 1, word));
			const bytePosition = idx.byteOf(wordPos(clamped));
			const result = await ble.writePosition(bytePosition);
			if (!result.success) {
				log.warn("booksync", "writePosition failed:", result.error);
			} else {
				setDevicePosition(bytePosition);
			}
		},
		[
			isConnected,
			connectedDescriptorId,
			connectedDevice?.deviceId,
			deviceActiveHash,
			wordExchangeFor,
		],
	);

	// Register the syncPosition hook so it fires every time BLE connects
	useEffect(() => {
		onConnected(() => {
			syncPosition();
		});
	}, [onConnected, syncPosition]);

	// Subscribe to the position char so device-side reader advances stream into
	// the app in real time. Stays alive for the duration of the multibook
	// connection. Each notify carries the same JSON shape buildPositionJson()
	// emits on a read.
	useEffect(() => {
		if (
			!isConnected ||
			connectedDescriptorId !== MULTI_BOOK_DESCRIPTOR_ID ||
			!connectedDevice?.deviceId
		) {
			return;
		}
		const deviceId = connectedDevice.deviceId;
		const serviceUuid = multibook.serviceUuid;
		const charUuid = multibook.characteristics.position.uuid;

		let cancelled = false;
		const startedAt = Date.now();
		const handle = (view: DataView) => {
			try {
				const text = positionNotifyDecoder.decode(view).replace(/\0+$/, "");
				if (!text) return;
				const parsed = JSON.parse(text) as { hash?: string; wordIndex?: number };
				if (!parsed.hash || typeof parsed.wordIndex !== "number") return;
				if (!Number.isFinite(parsed.wordIndex) || parsed.wordIndex < 0) return;
				void applyDevicePosition(parsed.hash, parsed.wordIndex);
			} catch (err) {
				log.warn("booksync", "position notify decode failed:", err);
			}
		};

		BleClient.startNotifications(deviceId, serviceUuid, charUuid, handle)
			.then(() => {
				if (cancelled) {
					BleClient.stopNotifications(deviceId, serviceUuid, charUuid).catch(() => {});
					return;
				}
				log("booksync", `position notify subscribed in ${Date.now() - startedAt}ms`);
			})
			.catch((err) => {
				log.warn("booksync", "position notify subscribe failed:", err);
			});

		return () => {
			cancelled = true;
			BleClient.stopNotifications(deviceId, serviceUuid, charUuid).catch((err) => {
				log("booksync", "position notify unsubscribe failed (likely disconnected):", err);
			});
		};
	}, [isConnected, connectedDescriptorId, connectedDevice?.deviceId, applyDevicePosition]);

	// ------------------------------------------------------------------
	// Book transfer
	// ------------------------------------------------------------------

	const transferBook = useCallback(
		async (
			bookId: string,
			onProgress?: (pct: number) => void,
			category: DeviceCategory = "book",
		) => {
			if (!isConnected) {
				setError("Not connected to device");
				return;
			}

			setError(null);
			setIsTransferring(true);
			setTransferProgress(0);
			// A revision intake waits until the text sent and the revision recorded for the device agree.
			const release = holdBookText(bookId);

			try {
				const [content, bookMeta] = await Promise.all([
					queries.getBookContent(bookId),
					queries.getBook(bookId),
				]);
				if (!content?.content) {
					throw new Error("Book content not found");
				}
				// Build a FRESH WordIndex from content for the upload. The lazily
				// rebuilt entries from a deserialized blob can have whitespace
				// embedded in `word` (materializeEntry trims trailing whitespace
				// but not internal whitespace introduced by ellipsis-across-newline
				// merges). Building from content runs the tokenizer state machine
				// which guarantees no whitespace inside any word.
				const tokenizer = tokenizerVersionOf(bookMeta?.tokenizerVersion);
				const uploadWordIndex = WordIndex.build(content.content, tokenizer);

				const onProgressBoth = (pct: number) => {
					setTransferProgress(pct);
					onProgress?.(pct);
				};

				if (connectedDescriptorId === MULTI_BOOK_DESCRIPTOR_ID && connectedDevice?.deviceId) {
					// Multi-book devices keep many books on disk. Uploading just
					// stockpiles. Which book the device is currently reading is
					// controlled separately via the multibook `active` characteristic
					// (set from the MultiBookSync component). Do NOT touch the app's
					// activeBookId on upload here.
					const stream = rsvpStreamVersionFor(tokenizer);
					const { bytes: rsvpBytes, chapterCount } = buildDeviceUpload({
						title: bookMeta?.title ?? "",
						author: bookMeta?.author,
						body: content.content,
						chaptersJson: content.chapters,
						wordIndex: uploadWordIndex,
						stream,
					});
					log(
						"booksync",
						`multibook upload: bookId=${bookId} version=2 stream=${stream} wordCount=${uploadWordIndex.wordCount} chapters=${chapterCount}`,
					);
					const text = new TextDecoder().decode(rsvpBytes);
					const blines = text.split("\n");
					const wIdx = blines.findIndex((l) => l.startsWith("@words "));
					const pIdx = blines.findIndex((l) => l.startsWith("@paragraphs "));
					const cIdx = blines.findIndex((l) => l.startsWith("@chapters "));
					const wordLines = pIdx > wIdx ? pIdx - wIdx - 1 : -1;
					const paraLines = cIdx > pIdx ? cIdx - pIdx - 1 : -1;
					const chapLines = cIdx >= 0 ? blines.length - cIdx - 2 : -1;
					log(
						"booksync",
						`multibook upload: rsvp size=${rsvpBytes.byteLength}B totalLines=${blines.length} wordLines=${wordLines} listEntries=${uploadWordIndex.wordCount} paraLines=${paraLines} chapLines=${chapLines}`,
					);
					const adapter = createBleAdapter(multiBookDescriptor, connectedDevice.deviceId);
					if (!adapter.transferFile) {
						throw new Error("Adapter missing transfer support");
					}
					const result = await adapter.transferFile(
						rsvpBytes,
						{ filename: `${bookId}.rsvp`, category },
						onProgressBoth,
					);
					if (!result.success) {
						throw new Error(result.error ?? "Transfer failed");
					}
					// Give the device's SD bus a moment to flush after the heavy
					// upload before issuing the next BLE writes. Without this slack
					// the active/position writes can time out and the connection
					// drops.
					await new Promise((r) => setTimeout(r, 500));
					// Auto-open the uploaded book on the device (D2). Compute the
					// hash client-side from the same filename + category the
					// firmware will see, so we don't need a round-trip to learn it.
					await queries.recordMultiBookRevision(
						connectedDevice.deviceId,
						bookId,
						bookMeta?.contentRev ?? FIRST_CONTENT_REV,
						stream,
					);
					const newHash = computeOnDeviceHash(bookId, category);
					const activeRes = await adapter.write("active", { hash: newHash });
					if (!activeRes.success) {
						log.warn("booksync", "auto-open after upload failed:", activeRes.error);
					}
					// Seed the device's per-book position with the app's word
					// position so the on-device reader resumes where the user left
					// off in-app.
					if (bookMeta?.wordPosition != null && bookMeta.wordPosition > 0) {
						const seedRes = await adapter.write("position", {
							hash: newHash,
							wordIndex: bookMeta.wordPosition,
						});
						if (!seedRes.success) {
							log.warn("booksync", "seed position after upload failed:", seedRes.error);
						}
					}
					await refreshDeviceLibrary();
				} else {
					// Single-book device holds exactly one book. Uploading replaces
					// the existing book and implicitly makes it active in both app
					// and device.
					const result = await ble.transferBook(
						content.content,
						bookId,
						onProgressBoth,
						bookMeta?.title ?? undefined,
					);
					if (!result.success) {
						throw new Error(result.error ?? "Transfer failed");
					}
					if (connectedDevice?.deviceId) {
						await queries.recordDeviceBookRevision(
							connectedDevice.deviceId,
							bookId,
							bookMeta?.contentRev ?? FIRST_CONTENT_REV,
						);
					}
					// ADR-0002 BLE seam: read canonical word_position; convert
					// to byte via the just-tokenized WordIndex for the
					// single-book esp32 (the firmware still speaks bytes).
					const book = await queries.getBook(bookId);
					const idx = await queries.loadBookWordIndex(bookId).catch(() => null);
					const pos =
						book && idx && idx.wordCount > 0
							? idx.byteOf(wordPos(Math.min(Math.max(book.wordPosition, 0), idx.wordCount - 1)))
							: 0;
					await ble.writePosition(pos);
					setDevicePosition(pos);
					await queries.setActiveBook(bookId);
					updateActiveBookId(bookId);
				}
			} catch (err) {
				const msg = err instanceof Error ? err.message : "Transfer failed";
				setError(msg);
				log.error("booksync", "transferBook error:", err);
			} finally {
				release();
				setIsTransferring(false);
				setTransferProgress(null);
			}
		},
		[
			isConnected,
			updateActiveBookId,
			connectedDescriptorId,
			connectedDevice?.deviceId,
			refreshDeviceLibrary,
		],
	);

	useEffect(() => {
		transferBookRef.current = (bookId, category) => transferBook(bookId, undefined, category);
	}, [transferBook]);

	// ------------------------------------------------------------------

	const clearError = useCallback(() => setError(null), []);

	const value: BookSyncContextType = {
		activeBookId,
		devicePosition,
		syncPosition,
		pushPosition,
		transferBook,
		isTransferring,
		transferProgress,
		error,
		clearError,
		onDevicePositionUpdate,
	};

	return <BookSyncContext.Provider value={value}>{children}</BookSyncContext.Provider>;
};
