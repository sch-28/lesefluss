import { describe, expect, it } from "vitest";
import type { Connection } from "@/services/connectors/connections";
import { directConnection } from "../index";

const connection = (id: string, connectedHere = true) =>
	({ id, label: id, kind: "s3", connectedHere }) as unknown as Connection;

describe("From your storage with one connection (LESE-365)", () => {
	it("opens the only connection set up here directly", () => {
		expect(directConnection(true, [connection("a"), connection("b", false)])?.id).toBe("a");
	});

	it("shows the picker for several, and the setup when storage is off or still loading", () => {
		expect(directConnection(true, [connection("a"), connection("b")])).toBeNull();
		expect(directConnection(false, [connection("a")])).toBeNull();
		expect(directConnection(true, undefined)).toBeNull();
		expect(directConnection(true, [])).toBeNull();
	});
});
