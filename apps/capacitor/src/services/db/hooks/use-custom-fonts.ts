import { arrayBufferToBase64, base64ToArrayBuffer } from "@lesefluss/book-import";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	CUSTOM_FONT_MAX_BYTES,
	checkFontFile,
	customFontId,
	FONT_FILE_MESSAGES,
	FONT_NAME_MAX,
	fontNameFromBytes,
	fontNameFromFile,
	registerCustomFont,
	registeredCustomFont,
	renameRegisteredFont,
	unregisterCustomFont,
} from "../../../theme/custom-fonts";
import type { FontFamily } from "../../../theme/reader-fonts";
import { sha256OfBytes } from "../../originals/paths";
import { queries } from "../queries";
import {
	addCustomFont,
	getCustomFontRows,
	removeCustomFont,
	renameCustomFont,
} from "../queries/custom-fonts";
import type { CustomFontRow } from "../schema";
import { customFontKeys, settingsKeys } from "./query-keys";

/** Every added font, registered with `document.fonts` before the list resolves. */
export async function loadCustomFonts(): Promise<FontFamily[]> {
	const rows = await getCustomFontRows();
	return rows.map(
		({ id, name, format, data }) =>
			registeredCustomFont(id) ??
			registerCustomFont({ id, name, format }, base64ToArrayBuffer(data)),
	);
}

export function useCustomFonts(enabled = true) {
	return useQuery({
		queryKey: customFontKeys.all,
		queryFn: loadCustomFonts,
		staleTime: Number.POSITIVE_INFINITY,
		enabled,
	});
}

export type AddFontResult = { ok: true; id: string } | { ok: false; message: string };

export async function addFontFile(file: File, now = Date.now()): Promise<AddFontResult> {
	// Checked before reading, so a wrong pick like a video never lands in WebView memory.
	if (file.size > CUSTOM_FONT_MAX_BYTES)
		return { ok: false, message: FONT_FILE_MESSAGES["too-large"] };
	const bytes = await file.arrayBuffer();
	const check = await checkFontFile(bytes);
	if (!check.ok) return { ok: false, message: FONT_FILE_MESSAGES[check.reason] };
	const id = customFontId(await sha256OfBytes(bytes));
	await addCustomFont({
		id,
		name: fontNameFromBytes(bytes) ?? fontNameFromFile(file.name),
		format: check.format,
		data: arrayBufferToBase64(bytes),
		createdAt: now,
	});
	return { ok: true, id };
}

/** A refused file leaves the current font as it is. */
export async function addAndPickFont(file: File): Promise<AddFontResult> {
	const result = await addFontFile(file);
	if (result.ok) await queries.saveSettings({ readerCustomFont: result.id });
	return result;
}

export type RemovedFont = { row: CustomFontRow; wasPicked: boolean };

/** Puts the reader back on the built-in font it had when the removed font was the pick. */
export async function removeFont(id: string): Promise<RemovedFont | null> {
	const row = await removeCustomFont(id);
	const settings = await queries.getSettings();
	const wasPicked = settings.readerCustomFont === id;
	if (wasPicked) await queries.saveSettings({ readerCustomFont: null });
	unregisterCustomFont(id);
	return row && { row, wasPicked };
}

export async function renameFont({ id, name }: { id: string; name: string }): Promise<void> {
	const trimmed = name.trim().slice(0, FONT_NAME_MAX);
	if (!trimmed) return;
	await renameCustomFont(id, trimmed);
	renameRegisteredFont(id, trimmed);
}

export async function restoreFont({ row, wasPicked }: RemovedFont): Promise<void> {
	await addCustomFont(row);
	if (wasPicked) await queries.saveSettings({ readerCustomFont: row.id });
}

export function useCustomFontMutations() {
	const qc = useQueryClient();
	const refresh = () => {
		qc.invalidateQueries({ queryKey: customFontKeys.all });
		qc.invalidateQueries({ queryKey: settingsKeys.all });
	};
	const add = useMutation({
		mutationFn: addAndPickFont,
		onSuccess: refresh,
	});
	const remove = useMutation({
		mutationFn: removeFont,
		onSuccess: refresh,
	});
	const restore = useMutation({
		mutationFn: restoreFont,
		onSuccess: refresh,
	});
	const rename = useMutation({
		mutationFn: renameFont,
		onSuccess: refresh,
	});
	return { add, remove, restore, rename };
}
