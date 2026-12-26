import { describe, expect, it } from "vitest";
import { imagePickHint } from "../image-pick-controls";

describe("the picture hint (L-44)", () => {
	it("says synced only while signed in", () => {
		expect(imagePickHint("resized", false)).toBe("A JPEG, PNG, WebP or GIF; it is resized.");
		expect(imagePickHint("resized", true)).toBe(
			"A JPEG, PNG, WebP or GIF; it is resized and synced.",
		);
	});
});
