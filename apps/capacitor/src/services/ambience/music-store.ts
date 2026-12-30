import { Capacitor } from "@capacitor/core";
import { hasOpfsApi, MUSIC_DIR, musicDirectory } from "../db/driver/web/opfs-layout";
import { dataDirFileStore } from "../originals/native";
import type { OriginalsBackend } from "../originals/paths";
import { opfsFileStore } from "../originals/web";
import type { PianoPiece } from "./pieces";

const nativeStore = dataDirFileStore(MUSIC_DIR);
const opfsStore = opfsFileStore(musicDirectory);

/** Some browsers have OPFS but cannot write to it from a page or rename a finished file. */
function canWriteOpfs(): boolean {
	if (!hasOpfsApi() || typeof FileSystemFileHandle === "undefined") return false;
	const handle = FileSystemFileHandle.prototype;
	return "createWritable" in handle && "move" in handle;
}

/** `music/` under Directory.Data on Android, under `/lesefluss` in OPFS elsewhere; null where nothing can be kept. */
export function musicStore(): OriginalsBackend | null {
	if (Capacitor.isNativePlatform()) return nativeStore;
	return canWriteOpfs() ? opfsStore : null;
}

export const pieceFileName = (piece: PianoPiece) => `${piece.hash}.mp3`;

/** Bytes of a piece on the device, for the piece player's segments; rejects when the file is gone. */
export async function readPieceRange(
	piece: PianoPiece,
	offset: number,
	length: number,
): Promise<Uint8Array> {
	const store = musicStore();
	if (!store) throw new Error("no music store");
	return store.readRange(pieceFileName(piece), offset, length);
}
