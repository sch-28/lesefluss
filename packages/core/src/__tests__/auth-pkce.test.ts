import { describe, expect, it, vi } from "vitest";
import { createPkcePair, exchangeHandoffCode, HandoffCodeRefusedError } from "../auth-handoff";

const SERVER = "https://lesefluss.test";

describe("createPkcePair", () => {
	it("makes the S256 challenge of RFC 7636's own example", async () => {
		// RFC 7636 appendix B: these 32 bytes give the verifier and challenge below.
		const rfcBytes = [
			116, 24, 223, 180, 151, 153, 224, 37, 79, 250, 96, 125, 216, 173, 187, 186, 22, 212, 37, 77,
			105, 214, 191, 240, 91, 88, 5, 88, 83, 132, 141, 121,
		];
		const random = vi.spyOn(crypto, "getRandomValues").mockImplementation(((array: Uint8Array) => {
			array.set(rfcBytes);
			return array;
		}) as typeof crypto.getRandomValues);
		const { verifier, challenge } = await createPkcePair();
		random.mockRestore();
		expect(verifier).toBe("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
		expect(challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
	});

	it("never repeats a verifier", async () => {
		const [a, b] = await Promise.all([createPkcePair(), createPkcePair()]);
		expect(a.verifier).not.toBe(b.verifier);
	});
});

describe("exchangeHandoffCode", () => {
	it("posts the code with its verifier and returns the new session token", async () => {
		const fetchImpl = vi.fn(async () => Response.json({ token: "fresh" }));
		await expect(exchangeHandoffCode(SERVER, "c0de", "v".repeat(43), fetchImpl)).resolves.toBe(
			"fresh",
		);
		expect(fetchImpl).toHaveBeenCalledWith(`${SERVER}/api/auth/mobile-handoff/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code: "c0de", verifier: "v".repeat(43) }),
		});
	});

	it("fails when the server refuses the code", async () => {
		const fetchImpl = vi.fn(async () => new Response("{}", { status: 400 }));
		await expect(exchangeHandoffCode(SERVER, "c0de", "v", fetchImpl)).rejects.toThrow(
			HandoffCodeRefusedError,
		);
	});

	it("fails on an answer without a token", async () => {
		const fetchImpl = vi.fn(async () => Response.json({}));
		await expect(exchangeHandoffCode(SERVER, "c0de", "v", fetchImpl)).rejects.toThrow(/no session/);
	});
});
