import { describe, expect, it } from "vitest";
import { COLLECTION_COVER_MAX_CHARS, isCollectionCoverImage, SyncCollectionSchema } from "../sync";

const b64 = (bytes: readonly number[] | string) =>
	btoa(typeof bytes === "string" ? bytes : String.fromCharCode(...bytes));
const PNG = `data:image/png;base64,${b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])}`;
const JPEG = `data:image/jpeg;base64,${b64([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1])}`;
const WEBP = `data:image/webp;base64,${b64("RIFF\x10\x00\x00\x00WEBPVP8 ")}`;

const row = (coverImage: unknown) => ({
	collectionId: "c1",
	name: "Shelf",
	sortOrder: 1,
	deleted: false,
	createdAt: 1,
	updatedAt: 1,
	coverImage,
});

describe("isCollectionCoverImage", () => {
	it("accepts WebP, JPEG and PNG whose bytes match the declared type", () => {
		expect(isCollectionCoverImage(PNG)).toBe(true);
		expect(isCollectionCoverImage(JPEG)).toBe(true);
		expect(isCollectionCoverImage(WEBP)).toBe(true);
	});

	it("refuses SVG, GIF and other types", () => {
		expect(
			isCollectionCoverImage(`data:image/svg+xml;base64,${b64("<svg onload=alert(1)>")}`),
		).toBe(false);
		expect(isCollectionCoverImage(`data:image/gif;base64,${b64("GIF89a\x01\x00\x01\x00")}`)).toBe(
			false,
		);
		expect(isCollectionCoverImage(`data:text/html;base64,${b64("<script>")}`)).toBe(false);
	});

	it("refuses bytes that do not match the declared type", () => {
		expect(isCollectionCoverImage(`data:image/png;base64,${b64("<svg><script>x</script>")}`)).toBe(
			false,
		);
		expect(isCollectionCoverImage(PNG.replace("image/png", "image/jpeg"))).toBe(false);
	});

	it("refuses anything that is not a plain base64 data URL", () => {
		expect(isCollectionCoverImage("https://example.com/a.png")).toBe(false);
		expect(isCollectionCoverImage(`${PNG}"><img src=x>`)).toBe(false);
		expect(isCollectionCoverImage(PNG.replace(";base64", ";charset=utf-8;base64"))).toBe(false);
		expect(isCollectionCoverImage("data:image/png;base64,")).toBe(false);
	});

	it("refuses a picture over the size cap", () => {
		const big = PNG + "A".repeat(COLLECTION_COVER_MAX_CHARS - PNG.length + 4);
		expect(isCollectionCoverImage(big.slice(0, COLLECTION_COVER_MAX_CHARS))).toBe(true);
		expect(isCollectionCoverImage(big)).toBe(false);
	});
});

describe("SyncCollectionSchema cover fields", () => {
	it("keeps both fields optional so an older client omits them", () => {
		const parsed = SyncCollectionSchema.parse(row(undefined));
		expect(parsed.coverImage).toBeUndefined();
		expect(parsed.coverBookId).toBeUndefined();
	});

	it("takes a valid picture, a null and a book id", () => {
		expect(SyncCollectionSchema.parse(row(PNG)).coverImage).toBe(PNG);
		expect(SyncCollectionSchema.parse(row(null)).coverImage).toBeNull();
		expect(
			SyncCollectionSchema.parse({ ...row(undefined), coverBookId: "0123abcd" }).coverBookId,
		).toBe("0123abcd");
	});

	it("rejects an SVG picture and a malformed book id", () => {
		expect(
			SyncCollectionSchema.safeParse(row(`data:image/svg+xml;base64,${b64("<svg>")}`)).success,
		).toBe(false);
		expect(
			SyncCollectionSchema.safeParse({ ...row(undefined), coverBookId: "../../etc" }).success,
		).toBe(false);
	});
});
