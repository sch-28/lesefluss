import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../test/render";

vi.mock("../confirm-dialog", () => ({
	ConfirmDialog: (p: {
		open: boolean;
		title: string;
		description?: string;
		onOpenChange: (open: boolean) => void;
		onConfirm?: () => void;
	}) =>
		p.open ? (
			<div>
				<p>{p.title}</p>
				<p>{p.description}</p>
				<button type="button" onClick={p.onConfirm}>
					Download
				</button>
				<button type="button" onClick={() => p.onOpenChange(false)}>
					Cancel
				</button>
			</div>
		) : null,
}));

const { LARGE_DOWNLOAD_BYTES, sizeLabel, totalSize, useDownloadSizeConfirm } = await import(
	"../download-size-confirm"
);

let confirmSize: ReturnType<typeof useDownloadSizeConfirm>["confirmSize"];
function Probe() {
	const sizeConfirm = useDownloadSizeConfirm();
	confirmSize = sizeConfirm.confirmSize;
	return <>{sizeConfirm.dialog}</>;
}

let view: Rendered | undefined;
afterEach(() => view?.unmount());

describe("the download size confirm (LESE-365)", () => {
	it("adds what is known and says when a size is missing", () => {
		expect(totalSize([1024, null, 1024])).toEqual({ bytes: 2048, isPartial: true });
		expect(sizeLabel({ bytes: 2048, isPartial: true })).toBe("at least 2 KB");
		expect(sizeLabel(totalSize([1024 ** 3]))).toBe("1 GB");
	});

	it("lets a smaller download through without asking", async () => {
		view = await render(<Probe />);
		await expect(confirmSize({ bytes: LARGE_DOWNLOAD_BYTES - 1, isPartial: false })).resolves.toBe(
			true,
		);
		expect(view.text()).toBe("");
	});

	it("asks above about 1 GB with the size, and goes on only when confirmed", async () => {
		view = await render(<Probe />);
		let answer: Promise<boolean> = Promise.resolve(false);
		await act(async () => {
			answer = confirmSize({ bytes: 2 * 1024 ** 3, isPartial: false });
		});
		expect(view.text()).toContain("Download 2 GB?");
		await click(view.getButton("Download"));
		await expect(answer).resolves.toBe(true);
		expect(view.text()).toBe("");

		await act(async () => {
			answer = confirmSize({ bytes: 3 * 1024 ** 3, isPartial: true });
		});
		expect(view.text()).toContain("Download at least 3 GB?");
		await click(view.getButton("Cancel"));
		await expect(answer).resolves.toBe(false);
	});

	it("answers no when its page goes while it asks, so the waiting download ends (LESE-367)", async () => {
		view = await render(<Probe />);
		let answer: Promise<boolean> = Promise.resolve(true);
		await act(async () => {
			answer = confirmSize({ bytes: 2 * 1024 ** 3, isPartial: false });
		});
		view.unmount();
		view = undefined;
		await expect(answer).resolves.toBe(false);
	});
});
