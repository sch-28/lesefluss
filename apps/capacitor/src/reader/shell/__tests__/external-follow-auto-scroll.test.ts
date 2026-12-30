import { describe, expect, it, vi } from "vitest";
import type { PositionController } from "../../position/controller";
import type { SaveWriter } from "../../position/save-writer";
import { createExternalFollow } from "../external-follow";

vi.mock("../go-there", () => ({ offerNewerPosition: vi.fn() }));
vi.mock("../follow-toast", () => ({
	dismissPosition: vi.fn(),
	offerPosition: vi.fn(),
	FOLLOW_TOAST_MS: 5000,
}));

function followWith(playback: ReturnType<PositionController["playback"]>) {
	const controller = {
		word: () => 100,
		playback: () => playback,
		isPlaying: () => false,
		browseAnchor: () => null,
		subscribe: () => () => {},
		adopt: vi.fn(),
		navigate: vi.fn(),
	} as unknown as PositionController;
	const writer = { adopt: vi.fn(), save: vi.fn(), skipped: vi.fn() } as unknown as SaveWriter;
	const follow = createExternalFollow({
		wordCount: 1000,
		seenRev: 1,
		durableWord: 100,
		controller,
		writer,
		isShown: () => true,
		stamps: { isFromElsewhereOnDevice: () => false, isOthers: () => true, lastWord: () => null },
	});
	follow.consider({ wordPosition: 500, updatedAt: 2 }, true);
	return { controller, writer };
}

describe("another device's position while auto-scroll runs (LESE-290)", () => {
	it("keeps the auto-scrolled word and only offers theirs, as the voice does", () => {
		const { controller, writer } = followWith("auto");
		expect(controller.adopt).not.toHaveBeenCalled();
		expect(writer.save).toHaveBeenCalledWith(100, "kept-local");
	});

	it("adopts it once no playback holds the position", () => {
		const { controller } = followWith(null);
		expect(controller.adopt).toHaveBeenCalledWith(500);
	});
});
