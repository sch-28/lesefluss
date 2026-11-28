// With LESEFLUSS_E2E=1, side effects record instead of happening; Playwright reads
// them through electronApp.evaluate(() => globalThis.__LESEFLUSS_E2E__).

export { isE2E } from "./dev-env";

type E2EState = { externalOpens: string[]; webPreferences: Record<string, unknown>[] };

function state(): E2EState {
	const g = globalThis as typeof globalThis & { __LESEFLUSS_E2E__?: E2EState };
	g.__LESEFLUSS_E2E__ ??= { externalOpens: [], webPreferences: [] };
	return g.__LESEFLUSS_E2E__;
}

export function e2eRecordExternalOpen(url: string): void {
	state().externalOpens.push(url);
}

export function e2eRecordWebPreferences(prefs: Record<string, unknown>): void {
	state().webPreferences.push(prefs);
}
