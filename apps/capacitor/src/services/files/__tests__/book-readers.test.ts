import { describe, expect, it, vi } from "vitest";
import { AuthedFetchError } from "../../authed-fetch";
import { fetchBookReaders } from "../book-readers";

const answer = vi.hoisted(() => ({ next: null as (() => Promise<Response>) | null }));

vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch: () => answer.next?.(),
}));

describe("who reads a book from the user", () => {
	it("takes the server's readers, each with the connections they reach", async () => {
		const readers = [{ userId: "u1", name: "Ben", reaches: ["c0ffee01"] }];
		answer.next = async () => Response.json({ readers });
		await expect(fetchBookReaders("b0000001")).resolves.toEqual(readers);
	});

	it("counts a book the server doesn't hold yet as read by no one, and fails on anything else", async () => {
		answer.next = async () => Promise.reject(new AuthedFetchError(404, "", null));
		await expect(fetchBookReaders("b0000001")).resolves.toEqual([]);
		answer.next = async () => Promise.reject(new AuthedFetchError(500, "", null));
		await expect(fetchBookReaders("b0000001")).rejects.toThrow();
		answer.next = async () => Response.json({ readers: [{ name: 3 }] });
		await expect(fetchBookReaders("b0000001")).rejects.toThrow();
	});
});
