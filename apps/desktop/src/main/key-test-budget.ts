/** Key tests per window; each one is a login attempt against an endpoint the page chose. */
export const KEY_TESTS_PER_WINDOW = 10;
export const KEY_TEST_WINDOW_MS = 60_000;

/** Thrown when the budget is used up, so the page can say to wait rather than that the address is wrong. */
export const E_KEY_TEST_LIMIT = "E_KEY_TEST_LIMIT";

export type KeyTestBudget = { take(): boolean };

export function createKeyTestBudget(now: () => number = Date.now): KeyTestBudget {
	let taken: number[] = [];
	return {
		take() {
			const t = now();
			taken = taken.filter((at) => t - at < KEY_TEST_WINDOW_MS);
			if (taken.length >= KEY_TESTS_PER_WINDOW) return false;
			taken.push(t);
			return true;
		},
	};
}

/** Pairing's key test and a draft's Test connection draw on this one budget, so neither doubles the other's. */
export const pageKeyTests = createKeyTestBudget();
