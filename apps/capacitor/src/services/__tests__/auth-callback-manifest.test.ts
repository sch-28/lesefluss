import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const APP = path.resolve(__dirname, "../../../android/app");
const read = (file: string) => fs.readFileSync(path.join(APP, file), "utf8");

/** The bodies of the intent filters that take VIEW. */
function viewFilters(manifest: string): string[] {
	return [...manifest.matchAll(/<intent-filter([^>]*)>([\s\S]*?)<\/intent-filter>/g)]
		.filter((m) => (m[2] ?? "").includes('android:name="android.intent.action.VIEW"'))
		.map((m) => `${m[1]}${m[2]}`);
}

describe("where Android delivers the sign-in callback (LESE-272)", () => {
	it("the release app registers no custom scheme, which any app could also register", () => {
		const schemes = viewFilters(read("src/main/AndroidManifest.xml")).flatMap((body) =>
			[...body.matchAll(/android:scheme="([^"]+)"/g)].map((m) => m[1]),
		);
		expect(schemes.filter((s) => s !== "https" && s !== "file" && s !== "content")).toEqual([]);
		expect(read("build.gradle")).not.toContain("authCallbackScheme");
	});

	it("the release app takes the callback only as a verified App Link on lesefluss.app", () => {
		const callback = viewFilters(read("src/main/AndroidManifest.xml")).filter((body) =>
			body.includes('android:path="/auth/app-callback"'),
		);
		expect(callback).toHaveLength(1);
		expect(callback[0]).toContain('android:autoVerify="true"');
		expect(callback[0]).toContain('android:host="lesefluss.app"');
	});

	it("only the dev build's own manifest registers the dev scheme", () => {
		expect(read("src/dev/AndroidManifest.xml")).toContain('android:scheme="lesefluss-dev"');
		expect(read("build.gradle")).toMatch(
			/if \(isDevApp\) \{[^}]*manifest\.srcFile 'src\/dev\/AndroidManifest\.xml'/,
		);
	});

	it("the pair link is a verified App Link on the exact /pair path (LESE-364)", () => {
		const pair = viewFilters(read("src/main/AndroidManifest.xml")).filter((body) =>
			body.includes('android:path="/pair"'),
		);
		expect(pair).toHaveLength(1);
		expect(pair[0]).toContain('android:autoVerify="true"');
		expect(pair[0]).not.toContain('android:pathPrefix="/pair');
		expect(
			read("src/main/java/app/lesefluss/MainActivity.java").match(/PairIntent\.restoreFragment/g),
		).toHaveLength(2);
	});
});
