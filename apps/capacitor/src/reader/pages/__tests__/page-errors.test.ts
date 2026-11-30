import { describe, expect, it } from "vitest";
import { openRetries, pagesOpenErrorOf } from "../page-errors";

describe("a streamed book that does not open", () => {
	it("sends a storage without parts to Keep offline and offers a retry only for a dropped one", () => {
		const reasons = [
			"SOURCE_NO_RANGES",
			"STREAM_KEEP_OFFLINE",
			"SOURCE_UNREACHABLE",
			"SOURCE_BAD_ANSWER",
		].map((code) => pagesOpenErrorOf(new Error(code)));
		expect(reasons).toEqual(["keep-offline", "keep-offline", "storage", "storage"]);
		expect(openRetries("storage")).toBe(true);
		expect(openRetries("keep-offline")).toBe(false);
		expect(openRetries("unreadable")).toBe(false);
	});
});
