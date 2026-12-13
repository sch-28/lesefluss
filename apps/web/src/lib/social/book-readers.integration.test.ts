// @vitest-environment node
//
// LESE-397.3: who reads an owner's page book from her file, and which of her
// connections each of them reaches, for the move sheet's friends block.
import { randomBytes, randomUUID } from "node:crypto";
import { collectionShareMatcher } from "@lesefluss/core";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { socialBlock, socialCollectionShare, syncBooks, syncConnectors } from "~/db/schema";
import { bookReaders } from "./book-readers";

const hasDb = Boolean(process.env.DATABASE_URL);
const SHA = "ab".repeat(32);
const OTHER_SHA = "cd".repeat(32);

describe.skipIf(!hasDb)("bookReaders (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const uid = (name: string) => `test-br-${name}-${run}`;
	const owner = uid("owner");
	const copyHolder = uid("copy");
	const listReader = uid("list");
	const otherListReader = uid("otherlist");
	const blocked = uid("blocked");
	const formerCopy = uid("former");
	const stranger = uid("stranger");
	const pendingReader = uid("pending");
	const mergedHolder = uid("merged");
	const users = [
		owner,
		copyHolder,
		listReader,
		otherListReader,
		blocked,
		formerCopy,
		stranger,
		pendingReader,
		mergedHolder,
	];
	const now = new Date();

	function row(
		userId: string,
		bookId: string,
		extra: Partial<typeof syncBooks.$inferInsert> = {},
	): typeof syncBooks.$inferInsert {
		return {
			userId,
			bookId,
			originUserId: owner,
			originBookId: "b0000001",
			title: "Comic",
			wordCount: 100,
			wordPosition: 0,
			positionUnit: "page",
			sourceSha256: SHA,
			updatedAt: now,
			...extra,
		};
	}

	async function shareWith(
		recipientId: string,
		sha256: string,
		withStorage: boolean,
		status: "accepted" | "pending" = "accepted",
	) {
		const matchKey = randomBytes(32).toString("hex");
		const digest = await (await collectionShareMatcher(matchKey))(sha256);
		await db.insert(socialCollectionShare).values({
			senderId: owner,
			recipientId,
			collectionId: `col-${recipientId}`,
			name: "List",
			status,
			matchKey,
			entries: [
				{
					title: "Comic",
					number: null,
					matchKey: digest,
					...(withStorage ? { storage: { connectorId: "c0ffee01", path: "a.cbz" } } : {}),
				},
			],
			entryCount: 1,
		});
	}

	beforeAll(async () => {
		await db
			.insert(user)
			.values(users.map((u) => ({ id: u, name: `Name ${u}`, email: `${u}@example.test` })));
		await db.insert(syncBooks).values([
			row(owner, "b0000001", { sourceConnectorId: "c0ffee01", sourcePath: "a.cbz" }),
			row(owner, "b0000002", {
				originBookId: "b0000002",
				positionUnit: "word",
				sourceSha256: null,
			}),
			row(owner, "b0000003", { originBookId: "b0000003", deleted: true, mergedInto: "b0000001" }),
			row(copyHolder, "c0000001"),
			row(mergedHolder, "c0000004", { originBookId: "b0000003" }),
			row(blocked, "c0000002"),
			row(formerCopy, "c0000003", { deleted: true }),
			row(stranger, "b0000001", { originUserId: stranger, originBookId: "b0000001" }),
		]);
		await shareWith(listReader, SHA, true);
		await shareWith(otherListReader, OTHER_SHA, true);
		// The sender sees a declined share as pending, so a pending one must not count either.
		await shareWith(pendingReader, SHA, true, "pending");
		await db.insert(socialBlock).values({ blockerId: blocked, blockedId: owner });
		await db.insert(syncConnectors).values(
			[
				{ userId: copyHolder, connectorId: "d0000001", sharedByConnectorId: "c0ffee01" },
				{ userId: copyHolder, connectorId: "d0000002", sharedByConnectorId: "c0ffee03" },
				{
					userId: listReader,
					connectorId: "d0000003",
					sharedByConnectorId: "c0ffee03",
					deleted: true,
				},
			].map((c) => ({
				kind: "s3" as const,
				label: "Shelf",
				displayHost: "s3.example.test",
				sharedBy: owner,
				createdAt: now,
				updatedAt: now,
				...c,
			})),
		);
	});

	afterAll(async () => {
		await db.delete(socialBlock).where(inArray(socialBlock.blockerId, users));
		await db.delete(socialCollectionShare).where(inArray(socialCollectionShare.senderId, users));
		await db.delete(syncConnectors).where(inArray(syncConnectors.userId, users));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, users));
		await db.delete(user).where(inArray(user.id, users));
	});

	test("names live copies (a merged-in book's too) and accepted lists with a place, each with the connections shared with them", async () => {
		const readers = await bookReaders(db, owner, "b0000001", now);
		expect(readers?.sort((a, b) => a.userId.localeCompare(b.userId))).toEqual(
			[
				{ userId: copyHolder, name: `Name ${copyHolder}`, reaches: ["c0ffee01", "c0ffee03"] },
				{ userId: listReader, name: `Name ${listReader}`, reaches: [] },
				{ userId: mergedHolder, name: `Name ${mergedHolder}`, reaches: [] },
			].sort((a, b) => a.userId.localeCompare(b.userId)),
		);
	});

	test("answers only the owner: another account's book is unknown", async () => {
		expect(await bookReaders(db, copyHolder, "b0000001", now)).toBeNull();
		expect(await bookReaders(db, owner, "c0000001", now)).toBeNull();
		expect(await bookReaders(db, owner, "ffffffff", now)).toBeNull();
	});

	test("a text book has no readers of its file", async () => {
		expect(await bookReaders(db, owner, "b0000002", now)).toEqual([]);
	});
});
