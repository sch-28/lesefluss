import { afterEach, describe, expect, it, vi } from "vitest";
import { copySelection } from "../copy-selection";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const copyToClipboard = vi.hoisted(() => vi.fn());
const device = vi.hoisted(() => ({ announces: false }));
vi.mock("../../../components/toast", () => ({ toast }));
vi.mock("../../../utils/clipboard", () => ({ copyToClipboard }));
vi.mock("@/services/device-info", () => ({ systemAnnouncesCopy: async () => device.announces }));

afterEach(() => {
	vi.clearAllMocks();
	device.announces = false;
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

	it("stays quiet on Android 13 and later, where the system's chip says it (LESE-372)", async () => {
		copyToClipboard.mockResolvedValue(true);
		device.announces = true;
		await copySelection("a word");
		expect(toast.success).not.toHaveBeenCalled();
		expect(toast.error).not.toHaveBeenCalled();
	});

	it("still reports a failed copy on Android 13 and later", async () => {
		copyToClipboard.mockResolvedValue(false);
		device.announces = true;
		await copySelection("a word");
		expect(toast.error).toHaveBeenCalledWith("Could not copy the text");
	});
});
