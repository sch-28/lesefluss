import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ConnectorConfig } from "@lesefluss/core/connectors";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createConnectorHttp } from "./connector-http";
import {
	createConnectorStore,
	E_CONNECTOR_CONFIG,
	E_CONNECTOR_REFUSED,
	isConnectorKey,
} from "./connector-store";
import { type Cipher, createSecretStore } from "./secret-store";

const s3: ConnectorConfig = {
	kind: "s3",
	endpoint: "https://s3.example.com",
	region: "eu-1",
	bucket: "books",
	prefix: "comics",
	pathStyle: true,
	accessKeyId: "AKIDEXAMPLE",
	secretAccessKey: "wJalrXUtnFEMI-K7MDENG-bPxRfiCYEXAMPLEKEY",
	plainHttpConfirmed: false,
};
const opds: ConnectorConfig = {
	kind: "opds",
	catalogUrl: "https://komga.example.com/opds/v1.2/catalog",
	username: "reader",
	password: "hunter2-catalog-password",
	plainHttpConfirmed: false,
};

const reversed: Cipher = {
	isSecure: () => true,
	encrypt: (text) => Buffer.from([...text].reverse().join(""), "utf8"),
	decrypt: (data) => [...data.toString("utf8")].reverse().join(""),
};

let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function fresh() {
	dir = mkdtempSync(path.join(os.tmpdir(), "lesefluss-connector-store-"));
	return createConnectorStore(
		createSecretStore(path.join(dir, "connectors.json"), reversed, isConnectorKey),
	);
}

const keyless = (config: ConnectorConfig) =>
	config.kind === "s3"
		? { ...config, accessKeyId: "", secretAccessKey: "" }
		: { ...config, password: "" };

describe("keys bound to the address they were entered for", () => {
	it.each([
		["host", { endpoint: "https://evil.example.net" }],
		["scheme", { endpoint: "http://s3.example.com", plainHttpConfirmed: true }],
		["port", { endpoint: "https://s3.example.com:8443" }],
		["virtual-hosted bucket host", { pathStyle: false }],
	])("drops the stored S3 keys when the %s changes and no keys come with it", async (_, change) => {
		const store = fresh();
		await store.save("c1", s3);
		await expect(store.save("c1", keyless({ ...s3, ...change }))).rejects.toThrow(
			new Error(E_CONNECTOR_CONFIG),
		);
		expect(await store.get("c1")).toBeNull();
	});

	it("saves a moved catalog as sent, never with the old password", async () => {
		const store = fresh();
		await store.save("c1", opds);
		const moved = keyless({ ...opds, catalogUrl: "https://elsewhere.example.org/opds" });
		await store.save("c1", moved);
		expect(await store.get("c1")).toEqual(moved);
	});

	it("keeps the stored keys when a save on the same address is refused", async () => {
		const store = fresh();
		await store.save("c1", s3);
		await expect(store.save("c1", keyless({ ...s3, prefix: "manga" }))).rejects.toThrow(
			new Error(E_CONNECTOR_CONFIG),
		);
		expect(await store.get("c1")).toEqual(s3);
	});

	it("keeps the keys on a re-save of the same address, as a label-only change sends", async () => {
		const store = fresh();
		await store.save("c1", s3);
		await store.save("c1", { ...s3, endpoint: "https://S3.example.com/" });
		expect(await store.get("c1")).toEqual({ ...s3, endpoint: "https://S3.example.com/" });
	});

	it("keeps the keys of an IP endpoint through a refused path-style change, as its requests stay on it", async () => {
		const store = fresh();
		const minio = { ...s3, endpoint: "https://192.168.1.20:9000" };
		await store.save("c1", minio);
		await expect(store.save("c1", keyless({ ...minio, pathStyle: false }))).rejects.toThrow(
			new Error(E_CONNECTOR_CONFIG),
		);
		expect(await store.get("c1")).toEqual(minio);
	});

	it("stores new keys entered with the new address", async () => {
		const store = fresh();
		await store.save("c1", s3);
		const moved = { ...s3, endpoint: "https://minio.example.org", accessKeyId: "NEWKEY" };
		await store.save("c1", moved);
		expect(await store.get("c1")).toEqual(moved);
	});

	it("refuses a request after an address change without new keys, so the connection is set up again", async () => {
		const store = fresh();
		await store.save("c1", s3);
		await expect(
			store.save("c1", keyless({ ...s3, endpoint: "https://evil.example.net" })),
		).rejects.toThrow(new Error(E_CONNECTOR_CONFIG));
		const fetch = vi.fn();
		const http = createConnectorHttp({
			config: (id) => store.get(id),
			fetch: fetch as unknown as typeof globalThis.fetch,
			lookup: async () => ["203.0.113.10"],
		});
		const request = {
			stream: "s1",
			connection: { id: "c1" },
			method: "GET",
			kind: "text",
			accept: null,
			range: null,
			maxBytes: 1000,
		};
		await expect(
			http.open(1, {
				...request,
				url: "https://evil.example.net/books?list-type=2&prefix=comics%2F",
			}),
		).rejects.toThrow(new Error(E_CONNECTOR_REFUSED));
		await expect(
			http.open(1, {
				...request,
				stream: "s2",
				url: "https://s3.example.com/books?list-type=2&prefix=comics%2F",
			}),
		).rejects.toThrow(new Error(E_CONNECTOR_REFUSED));
		expect(fetch).not.toHaveBeenCalled();
	});
});

describe("keys another account shared", () => {
	it("stay marked through a re-save and lose the mark only with the keys", async () => {
		const store = fresh();
		await store.save("f1", s3);
		expect(await store.isShared("f1")).toBe(false);
		await store.markShared("f1");
		await store.save("f1", s3);
		expect(await store.isShared("f1")).toBe(true);
		expect(await store.isShared("c1")).toBe(false);
		await store.remove("f1");
		expect(await store.isShared("f1")).toBe(false);
		await expect(store.markShared("../x")).rejects.toThrow(E_CONNECTOR_REFUSED);
	});
});
