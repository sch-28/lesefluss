export type Rng = {
	next(): number;
	int(lo: number, hi: number): number;
	pick<T>(items: readonly T[]): T;
};

export function mulberry32(seed: number): Rng {
	let a = seed >>> 0;
	const next = () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
	return { next, int, pick: (items) => items[int(0, items.length - 1)] };
}

export function weighted<T extends string>(rng: Rng, weights: Readonly<Record<T, number>>): T {
	const names = Object.keys(weights) as T[];
	let roll = rng.next() * names.reduce((sum, name) => sum + weights[name], 0);
	for (const name of names) {
		roll -= weights[name];
		if (roll < 0) return name;
	}
	return names[names.length - 1];
}

/**
 * Delta debugging over a failing sequence: drops ever smaller chunks while it still fails,
 * then zeroes each step's parameters. Every candidate replays from scratch, so a step
 * means the same thing wherever it lands.
 */
export async function shrink<S>(
	steps: readonly S[],
	fails: (candidate: readonly S[]) => Promise<string | null>,
	simplify: (step: S) => S | null,
	budgetMs: number,
): Promise<{ steps: S[]; message: string; tries: number }> {
	const until = Date.now() + budgetMs;
	let best = [...steps];
	let message = (await fails(best)) ?? "the failure did not replay";
	let tries = 1;
	const attempt = async (candidate: S[]) => {
		if (Date.now() > until) return false;
		tries++;
		const failure = await fails(candidate);
		if (failure === null) return false;
		best = candidate;
		message = failure;
		return true;
	};
	for (let chunk = Math.max(1, best.length >> 1); chunk >= 1; chunk >>= 1) {
		let start = 0;
		while (start < best.length) {
			const candidate = [...best.slice(0, start), ...best.slice(start + chunk)];
			if (candidate.length > 0 && (await attempt(candidate))) continue;
			start += chunk;
		}
	}
	for (let i = 0; i < best.length; i++) {
		const simpler = simplify(best[i]);
		if (simpler) await attempt([...best.slice(0, i), simpler, ...best.slice(i + 1)]);
	}
	return { steps: best, message, tries };
}
