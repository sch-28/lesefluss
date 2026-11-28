import type { ReaderStatusItem } from "@lesefluss/core";
import { BatteryMedium } from "lucide-react";
import { useEffect, useState } from "react";
import { formatClock } from "@/utils/date-utils";
import { formatPercent } from "@/utils/format-percent";
import type { StatusValues } from "./status-values";

type Battery = EventTarget & { level: number };
type BatteryNavigator = Navigator & { getBattery?: () => Promise<Battery> };

const MINUTE_MS = 60_000;

/** The time, each minute; on e-ink only at a page turn, as the screen redraws only then. */
function useNow(isEink: boolean, turn: string) {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		if (isEink) return;
		let timer = 0;
		const tick = () => {
			setNow(Date.now());
			timer = window.setTimeout(tick, MINUTE_MS - (Date.now() % MINUTE_MS));
		};
		timer = window.setTimeout(tick, MINUTE_MS - (Date.now() % MINUTE_MS));
		return () => clearTimeout(timer);
	}, [isEink]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a turn is what re-reads the time on e-ink
	useEffect(() => {
		if (isEink) setNow(Date.now());
	}, [isEink, turn]);
	return now;
}

/** The charge 0–1 where the WebView tells it, else null; on e-ink read again only at a turn. */
function useBatteryLevel(isWanted: boolean, isEink: boolean, turn: string) {
	const [battery, setBattery] = useState<Battery | null>(null);
	const [level, setLevel] = useState<number | null>(null);
	useEffect(() => {
		const nav = navigator as BatteryNavigator;
		if (!isWanted || !nav.getBattery) return;
		let isLive = true;
		nav
			.getBattery()
			.then((found) => {
				if (!isLive) return;
				setBattery(found);
				setLevel(found.level);
			})
			.catch(() => {});
		return () => {
			isLive = false;
		};
	}, [isWanted]);
	useEffect(() => {
		if (!battery || isEink) return;
		const read = () => setLevel(battery.level);
		battery.addEventListener("levelchange", read);
		return () => battery.removeEventListener("levelchange", read);
	}, [battery, isEink]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a turn is what re-reads the charge on e-ink
	useEffect(() => {
		if (battery && isEink) setLevel(battery.level);
	}, [battery, isEink, turn]);
	return isWanted ? level : null;
}

const joined = (parts: (string | null)[]) => parts.filter(Boolean).join(" · ");

/**
 * The line of reading facts under the text while the bars are hidden. Its height is
 * fixed, so a value that changes or goes missing moves no line of the book.
 */
export function StatusLine({
	items,
	values,
	isEink,
	turn,
}: {
	items: readonly ReaderStatusItem[];
	values: StatusValues;
	isEink: boolean;
	/** Changes with every page turn or move; e-ink re-reads the clock and charge on it. */
	turn: string;
}) {
	const has = (item: ReaderStatusItem) => items.includes(item);
	const now = useNow(isEink, turn);
	const level = useBatteryLevel(has("battery"), isEink, turn);
	const pick = (item: Exclude<ReaderStatusItem, "clock" | "battery">) =>
		has(item) ? values[item] : null;
	const start = joined([pick("chapterTitle"), pick("chapterLeft")]);
	const clock = has("clock") ? formatClock(now) : null;
	const end = joined([pick("page"), pick("percent")]);
	return (
		<div className="reader-status-line text-xs" data-testid="reader-status-line" aria-hidden>
			<span className="truncate text-left">{start}</span>
			<span className="flex min-w-0 items-center justify-center gap-2">
				{clock && <span className="truncate">{clock}</span>}
				{clock && level !== null && <span>·</span>}
				{level !== null && (
					<span className="flex items-center gap-1">
						<BatteryMedium className="size-3.5" />
						{formatPercent(level * 100)}
					</span>
				)}
			</span>
			<span className="truncate text-right">{end}</span>
		</div>
	);
}
