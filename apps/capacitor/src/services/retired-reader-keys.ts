const RETIRED_KEYS = [
	"lesefluss:labs-new-reader",
	"lesefluss:labs-unlocked",
	"lesefluss:reader-flags",
];
const RETIRED_CHOICE_PREFIX = "lesefluss:reader-choice:";

/**
 * The labs switch, the per-book reader choice and the remote reader flag
 * picked between two readers; with one reader left they mean nothing. They
 * never held a position, so dropping them moves no book.
 */
export function clearRetiredReaderKeys(): void {
	try {
		const retired = [...RETIRED_KEYS];
		for (let i = 0; i < localStorage.length; i++) {
			const key = localStorage.key(i);
			if (key?.startsWith(RETIRED_CHOICE_PREFIX)) retired.push(key);
		}
		for (const key of retired) localStorage.removeItem(key);
	} catch {
		// no storage: nothing was kept to clear
	}
}
