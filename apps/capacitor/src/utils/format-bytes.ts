const UNITS = ["KB", "MB", "GB", "TB"];

/**
 * Binary units with one decimal, none when it is zero ("180 MB", "12.3 MB"). The
 * unit is chosen after rounding, so a value that would display as "1024 MB" reads
 * "1 GB" instead.
 */
export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
	let value = bytes / 1024;
	let unit = 0;
	while (unit < UNITS.length - 1 && Number(value.toFixed(1)) >= 1024) {
		value /= 1024;
		unit++;
	}
	return `${value.toFixed(1).replace(/\.0$/, "")} ${UNITS[unit]}`;
}

/** "63 of 180 MB": one unit when both read the same. */
export function formatBytePair(part: number, whole: number): string {
	const [wholeValue, unit] = formatBytes(whole).split(" ");
	const [partValue, partUnit] = formatBytes(part).split(" ");
	return partUnit === unit
		? `${partValue} of ${wholeValue} ${unit}`
		: `${formatBytes(part)} of ${formatBytes(whole)}`;
}
