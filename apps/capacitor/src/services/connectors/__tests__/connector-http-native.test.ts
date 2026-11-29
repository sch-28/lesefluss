import { beforeEach, describe, expect, it, vi } from "vitest";

const plugin = vi.hoisted(() => ({
	confirmPlainHttp: vi.fn(async (_: { address: string }) => ({ plainHttpGrant: "native-id-1" })),
	request: vi.fn(async (_: Record<string, unknown>) => ({
		status: 200,
		body: "",
		truncated: false,
		headers: { contentType: null, contentLength: null, location: null },
	})),
}));

vi.mock("@capacitor/core", () => ({
	Capacitor: { getPlatform: () => "android" },
	registerPlugin: () => plugin,
}));

import { connectorRequest } from "../connector-http";

beforeEach(() => {
	plugin.confirmPlainHttp.mockClear();
	plugin.request.mockClear();
});

describe("connector requests on Android", () => {
	it("name a confirmed plain-http host by the id native code handed out, never by the host", async () => {
		await connectorRequest({
			url: "http://nas.local:8080/opds",
			method: "GET",
			headers: {},
			plainHttpHost: "NAS.local",
		});
		expect(plugin.confirmPlainHttp).toHaveBeenCalledWith({ address: "http://nas.local/" });
		const sent = plugin.request.mock.calls[0][0];
		expect(sent).toEqual({
			url: "http://nas.local:8080/opds",
			method: "GET",
			headers: {},
			plainHttpGrant: "native-id-1",
		});
		expect(sent).not.toHaveProperty("plainHttpHost");

		await connectorRequest({
			url: "http://nas.local:8080/opds/next",
			method: "GET",
			headers: {},
			plainHttpHost: "nas.local",
		});
		expect(plugin.confirmPlainHttp).toHaveBeenCalledTimes(1);
	});

	it("send https without any connection id", async () => {
		await connectorRequest({
			url: "https://s3.example.com/bucket",
			method: "HEAD",
			headers: {},
			plainHttpHost: null,
		});
		expect(plugin.confirmPlainHttp).not.toHaveBeenCalled();
		expect(plugin.request.mock.calls[0][0]).toMatchObject({ plainHttpGrant: null });
	});
});
