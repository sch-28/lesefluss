import type { Page } from "@playwright/test";

declare global {
	interface Window {
		__e2e_speech?: { utterances: () => number; text: () => string; speak: (words: number) => void };
	}
}

/**
 * A fake `speechSynthesis` that speaks only when the test says so: `speak(n)`
 * fires n word boundaries, then ends the utterance and starts the next.
 */
export async function installFakeSpeech(page: Page) {
	await page.addInitScript(() => {
		type Utterance = {
			text: string;
			onstart: ((e: unknown) => void) | null;
			onboundary: ((e: { name: string; charIndex: number }) => void) | null;
			onend: ((e: unknown) => void) | null;
			onerror: ((e: { error: string }) => void) | null;
			words?: RegExpMatchArray[];
			next?: number;
		};
		const voice = {
			voiceURI: "e2e",
			name: "E2E voice",
			lang: "en-US",
			localService: true,
			default: true,
		};
		const queue: Utterance[] = [];
		let current: Utterance | null = null;
		let spoken = 0;
		const startNext = () => {
			current = queue.shift() ?? null;
			if (!current) return;
			spoken++;
			current.words = [...current.text.matchAll(/\S+/g)];
			current.next = 0;
			current.onstart?.({});
		};
		const synth = {
			speaking: false,
			pending: false,
			paused: false,
			getVoices: () => [voice],
			addEventListener: () => {},
			removeEventListener: () => {},
			speak: (u: Utterance) => {
				queue.push(u);
				if (!current) startNext();
			},
			cancel: () => {
				const dropped = [current, ...queue].filter((u): u is Utterance => u != null);
				queue.length = 0;
				current = null;
				for (const u of dropped) u.onerror?.({ error: "canceled" });
			},
			pause: () => {},
			resume: () => {},
		};
		class FakeUtterance {
			text: string;
			rate = 1;
			pitch = 1;
			lang = "";
			voice: unknown = null;
			onstart = null;
			onboundary = null;
			onend = null;
			onerror = null;
			constructor(text: string) {
				this.text = text;
			}
		}
		Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
		Object.defineProperty(window, "SpeechSynthesisUtterance", {
			value: FakeUtterance,
			configurable: true,
		});
		window.__e2e_speech = {
			utterances: () => spoken,
			text: () => current?.text ?? "",
			speak: (words) => {
				for (let i = 0; i < words && current; i++) {
					const u: Utterance = current;
					const word = u.words?.[u.next ?? 0];
					if (word) {
						u.next = (u.next ?? 0) + 1;
						u.onboundary?.({ name: "word", charIndex: word.index ?? 0 });
					} else {
						i--;
						current = null;
						u.onend?.({});
						if (!current) startNext();
					}
				}
			},
		};
	});
}

export const utterances = (page: Page) =>
	page.evaluate(() => window.__e2e_speech?.utterances() ?? 0);
export const speak = (page: Page, words: number) =>
	page.evaluate((words) => window.__e2e_speech?.speak(words), words);

export const spokenText = (page: Page) => page.evaluate(() => window.__e2e_speech?.text() ?? "");
