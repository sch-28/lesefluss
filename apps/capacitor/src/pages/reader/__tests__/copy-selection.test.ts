import { afterEach, describe, expect, it, vi } from "vitest";
import { copySelection } from "../copy-selection";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const copyToClipboard = vi.hoisted(() => vi.fn());
vi.mock("../../../components/toast", () => ({ toast }));
vi.mock("../../../utils/clipboard", () => ({ copyToClipboard }));

afterEach(() => {
	vi.clearAllMocks();
});

describe("copySelection", () => {
	it("puts the selected text on the clipboard, trimmed", async () => {
		copyToClipboard.mockResolvedValue(true);
		await copySelection("  It was a bright cold day.\n");
		expect(copyToClipboard).toHaveBeenCalledWith("It was a bright cold day.");
		expect(toast.success).toHaveBeenCalledWith("Copied");
	});

	it("says so when the clipboard refuses", async () => {
		copyToClipboard.mockResolvedValue(false);
		await copySelection("word");
		expect(toast.error).toHaveBeenCalledWith("Could not copy the text");
	});

	it("copies nothing for an empty selection", async () => {
		await copySelection("   ");
		expect(copyToClipboard).not.toHaveBeenCalled();
	});
});
