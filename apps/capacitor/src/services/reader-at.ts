/** The reader's `at` search param: a word index, or nothing for any other value. */
export function readerAtParam(value: unknown): number | undefined {
	const at = typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : value;
	return typeof at === "number" && Number.isSafeInteger(at) && at >= 0 ? at : undefined;
}
