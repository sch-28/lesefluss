// @vitest-environment node
import { describe, expect, it } from "vitest";
import { devBuildEnv, parseArgs } from "./build-dev-app.mjs";

describe("the dev build script (LESE-134.9)", () => {
	it("needs the sync server, so a dev build never falls back to the configured one", () => {
		expect(parseArgs([]).error).toMatch(/--server/);
		expect(parseArgs(["--install"]).error).toMatch(/--server/);
		expect(parseArgs(["--server"]).error).toMatch(/--server/);
	});

	it("takes an http(s) server and the install switch", () => {
		expect(parseArgs(["--server", "https://staging.example/"])).toEqual({
			server: "https://staging.example",
			isInstall: false,
		});
		expect(parseArgs(["--server", "http://192.168.1.5:3000", "--install"])).toEqual({
			server: "http://192.168.1.5:3000",
			isInstall: true,
		});
	});

	it("refuses anything else", () => {
		expect(parseArgs(["--server", "staging.example"]).error).toMatch(/not a URL/);
		expect(parseArgs(["--server", "ftp://staging.example"]).error).toMatch(/http/);
		expect(parseArgs(["--server", "https://a.example", "--release"]).error).toMatch(/unknown/);
	});

	it("builds the web app with the dev marker and the chosen server over the caller's env", () => {
		const env = devBuildEnv("https://staging.example", {
			PATH: "/bin",
			VITE_SYNC_URL: "https://lesefluss.app",
		});
		expect(env).toEqual({
			PATH: "/bin",
			VITE_APP_VARIANT: "dev",
			VITE_SYNC_URL: "https://staging.example",
		});
	});
});
