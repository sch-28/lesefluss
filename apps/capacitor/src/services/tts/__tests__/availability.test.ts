import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	isDesktop: true,
	getVoices: vi.fn(),
	info: vi.fn(),
}));

vi.mock("../../../utils/platform", () => ({
	get IS_DESKTOP() {
		return state.isDesktop;
	},
}));
vi.mock("../index", () => ({ ttsEngine: { getVoices: state.getVoices } }));
vi.mock("../use-voices", () => ({ useTtsVoices: () => ({ data: undefined }) }));
vi.mock("../../../components/toast", () => ({ toast: { info: state.info } }));

const { startReadAloudIfAvailable, READ_ALOUD_MISSING_TOAST } = await import("../availability");

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
	state.isDesktop = true;
	state.getVoices.mockReset();
	state.info.mockReset();
});

describe("startReadAloudIfAvailable", () => {
	it("says so instead of starting on a computer without voices", async () => {
		state.getVoices.mockResolvedValue({ voices: [] });
		const start = vi.fn();
		startReadAloudIfAvailable(start);
		await settle();
		expect(start).not.toHaveBeenCalled();
		expect(state.info).toHaveBeenCalledWith(READ_ALOUD_MISSING_TOAST);
	});

	it("treats a voice list that fails as no voices", async () => {
		state.getVoices.mockRejectedValue(new Error("no speech dispatcher"));
		const start = vi.fn();
		startReadAloudIfAvailable(start);
		await settle();
		expect(start).not.toHaveBeenCalled();
		expect(state.info).toHaveBeenCalledOnce();
	});

	it("starts on a computer with voices", async () => {
		state.getVoices.mockResolvedValue({ voices: [{ id: "en" }] });
		const start = vi.fn();
		startReadAloudIfAvailable(start);
		await settle();
		expect(start).toHaveBeenCalledOnce();
		expect(state.info).not.toHaveBeenCalled();
	});

	it("starts at once outside the desktop app, without asking for voices", () => {
		state.isDesktop = false;
		const start = vi.fn();
		startReadAloudIfAvailable(start);
		expect(start).toHaveBeenCalledOnce();
		expect(state.getVoices).not.toHaveBeenCalled();
	});
});
