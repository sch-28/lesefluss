import type { Page } from "@playwright/test";
import {
	buildStardict,
	filesOf,
} from "../../apps/capacitor/src/services/dictionaries/__tests__/stardict-fixture";

// Commit that added Settings > Dictionaries and the import.
export const DICTIONARIES_SINCE = "96655cbc";
export const SHOT_DICTIONARY = "Shot English Dictionary";
export const SHOT_ENTRY_TEXT = "studies points, lines";

const WORDS: Array<[string, string]> = [
	[
		"geometry",
		`<b>geometry</b> <i>noun</i><ol><li>The branch of mathematics that ${SHOT_ENTRY_TEXT}, surfaces and solids.</li><li>The shape and arrangement of the parts of something.</li></ol>`,
	],
	["time", "<b>time</b> <i>noun</i><p>The continued progress of existence and events.</p>"],
	["traveller", "<b>traveller</b> <i>noun</i><p>A person who travels, or often travels.</p>"],
];

/** Imports a small StarDict dictionary through the Dictionaries page's own file input. */
export async function importShotDictionary(page: Page): Promise<void> {
	const fixture = buildStardict({
		name: SHOT_DICTIONARY,
		stem: "shot",
		words: WORDS,
		lang: "en",
		sameTypeSequence: "h",
	});
	const files = await Promise.all(
		filesOf(fixture).map(async (file) => ({
			name: file.name,
			mimeType: "application/octet-stream",
			buffer: Buffer.from(await file.arrayBuffer()),
		})),
	);
	await page.getByTestId("dictionary-add-file").setInputFiles(files);
	// The import row carries the name too while it runs; only the ready row means the words are in.
	await page
		.getByTestId("dictionary-row")
		.filter({ hasText: SHOT_DICTIONARY })
		.waitFor({ timeout: 30_000 });
}
