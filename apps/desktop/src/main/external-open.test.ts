import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("electron", () => ({ shell: { openExternal: vi.fn() } }));
vi.mock("./e2e-hooks", () => ({ isE2E: () => false, e2eRecordExternalOpen: vi.fn() }));

const { openExternal } = await import("./external-open");

let bin: string;
let path: string | undefined;
const fakeXdgOpen = (script: string) => {
	const file = join(bin, "xdg-open");
	writeFileSync(file, `#!/bin/sh\n${script}\n`);
	chmodSync(file, 0o755);
};

beforeEach(() => {
	bin = mkdtempSync(join(tmpdir(), "xdg-open-"));
	path = process.env.PATH;
	process.env.PATH = `${bin}:${path}`;
});
afterEach(() => {
	process.env.PATH = path;
	rmSync(bin, { recursive: true, force: true });
});

describe.runIf(process.platform === "linux")("openExternal through xdg-open", () => {
	test("returns once xdg-open exits, while the browser it started still holds stderr", async () => {
		fakeXdgOpen("sleep 5 &\nexit 0");
		const started = Date.now();
		await openExternal("https://lesefluss.app/auth/mobile-callback");
		expect(Date.now() - started).toBeLessThan(2000);
	});

	test("rejects with xdg-open's error when it fails", async () => {
		fakeXdgOpen("echo 'no handler' >&2\nexit 3");
		await expect(openExternal("https://lesefluss.app/")).rejects.toThrow(/exit 3/);
	});

	test("never runs for a non-web link", async () => {
		fakeXdgOpen("exit 0");
		await expect(openExternal("lesefluss://auth-callback?code=x")).rejects.toThrow(/refusing/);
	});
});
