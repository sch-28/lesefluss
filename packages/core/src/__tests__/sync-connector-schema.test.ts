import { describe, expect, it } from "vitest";
import { SyncConnectorSchema } from "../sync";

const row = {
	connectorId: "0123abcd",
	kind: "s3" as const,
	label: "Comics",
	displayHost: "abc.r2.cloudflarestorage.com",
	plainHttp: false,
	deleted: false,
	createdAt: 1,
	updatedAt: 2,
};

describe("SyncConnectorSchema", () => {
	it("accepts a host, a host with a port and a bracketed IPv6 host", () => {
		for (const displayHost of ["abc.r2.cloudflarestorage.com", "nas.local:8080", "[::1]:9000"]) {
			expect(SyncConnectorSchema.safeParse({ ...row, displayHost }).success).toBe(true);
		}
	});

	it("refuses a display host that could carry a credential or a path", () => {
		for (const displayHost of [
			"user:pass@nas.local",
			"https://nas.local",
			"nas.local/opds?token=x",
			"nas.local:8080/x",
			"",
		]) {
			expect(SyncConnectorSchema.safeParse({ ...row, displayHost }).success).toBe(false);
		}
	});

	it("refuses an unknown kind and an over-long label", () => {
		expect(SyncConnectorSchema.safeParse({ ...row, kind: "webdav" }).success).toBe(false);
		expect(SyncConnectorSchema.safeParse({ ...row, label: "x".repeat(41) }).success).toBe(false);
	});

	it("drops any extra field, so a stray secret never reaches the server", () => {
		const parsed = SyncConnectorSchema.parse({ ...row, secretAccessKey: "s3cr3t" });
		expect(parsed).not.toHaveProperty("secretAccessKey");
	});
});
