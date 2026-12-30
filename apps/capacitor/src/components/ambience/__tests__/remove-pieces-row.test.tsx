import { beforeEach, expect, it, vi } from "vitest";
import { click, render } from "@/test/render";

const music = vi.hoisted(() => ({ removeMusic: vi.fn(), state: { bytesPresent: 1024 * 1024 } }));
vi.mock("@/services/ambience/music", () => ({
	removeMusic: music.removeMusic,
	getMusicState: () => music.state,
	subscribeMusic: () => () => {},
}));
const error = vi.hoisted(() => vi.fn());
vi.mock("../../toast", () => ({ toast: { error } }));
const { RemovePiecesRow } = await import("../remove-pieces-row");

beforeEach(() => error.mockClear());

it("keeps the row and says so when a piece could not be removed", async () => {
	music.removeMusic.mockResolvedValue(false);
	const view = await render(<RemovePiecesRow />);
	await click(view.getButton("Remove piano pieces · 1 MB"));
	expect(error).toHaveBeenCalledWith("Couldn't remove the piano pieces");
	expect(view.getButton("Remove piano pieces · 1 MB").disabled).toBe(false);
});
