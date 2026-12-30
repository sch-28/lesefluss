import type { ThemeSide } from "@lesefluss/core";
import { useEffect, useRef } from "react";
import { toast } from "../components/toast";
import { type CustomTheme, isHardToRead } from "../theme/custom-theme";
import { DEFAULT_THEME_BY_MODE } from "../theme/registry";

export const KEEP_THEME_MS = 15_000;
const KEEP_TOAST_ID = "theme-keep";

/** The ids of hard-to-read themes this device was told to keep, as the setting stores them. */
export function keptThemeIds(raw: string | undefined): ReadonlySet<string> {
	return new Set((raw ?? "").split(" ").filter(Boolean));
}

export function withKeptTheme(raw: string | undefined, id: string): string {
	return [...keptThemeIds(raw), id].join(" ");
}

/**
 * When a theme this device just picked or edited shows text that is hard to read, asks
 * to keep it and goes back to the side's last readable theme after `KEEP_THEME_MS`
 * unless kept. Only `armedId` is asked about: the revert is a synced write, and one
 * fired by a sync arrival or a schedule flip on an unattended device would undo a
 * choice another device kept.
 */
export function useHardToReadGuard({
	isLoaded,
	armedId,
	shown,
	sideIds,
	kept,
	onKeep,
	onRevert,
}: {
	isLoaded: boolean;
	armedId: string | null;
	/** The custom theme on screen; null for a built-in or under e-ink. */
	shown: CustomTheme | null;
	sideIds: Record<ThemeSide, string>;
	kept: ReadonlySet<string>;
	onKeep: (id: string) => void;
	onRevert: (id: string) => void;
}) {
	const readableIds = useRef<Partial<Record<ThemeSide, string>>>({});
	const callbacks = useRef({ onKeep, onRevert });
	callbacks.current = { onKeep, onRevert };

	const isShownReadable = !shown || !isHardToRead(shown.colors) || kept.has(shown.id);
	const needsAsking = !isShownReadable && shown?.id === armedId;
	const askId = isLoaded && needsAsking && shown ? shown.id : null;
	const askSide = shown?.mode;
	const askName = shown?.name;

	useEffect(() => {
		if (isLoaded && isShownReadable) readableIds.current = { ...sideIds };
	});

	useEffect(() => {
		if (!askId || !askSide) return;
		const before = readableIds.current[askSide];
		const revertTo = before && before !== askId ? before : DEFAULT_THEME_BY_MODE[askSide];
		let isSettled = false;
		const timer = setTimeout(() => {
			isSettled = true;
			callbacks.current.onRevert(revertTo);
			toast.info("Switched back to a readable theme.", { id: KEEP_TOAST_ID, themeSafe: true });
		}, KEEP_THEME_MS);
		toast.warning(`"${askName}" is hard to read. Keep this theme?`, {
			id: KEEP_TOAST_ID,
			duration: KEEP_THEME_MS,
			countdown: true,
			themeSafe: true,
			action: {
				label: "Keep",
				onClick: () => {
					isSettled = true;
					clearTimeout(timer);
					callbacks.current.onKeep(askId);
				},
			},
		});
		return () => {
			clearTimeout(timer);
			if (!isSettled) toast.dismiss(KEEP_TOAST_ID);
		};
	}, [askId, askSide, askName]);
}
