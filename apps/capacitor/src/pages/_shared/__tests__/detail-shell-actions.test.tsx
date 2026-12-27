import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

vi.mock("../../../components/app-shell/page-header", () => ({
	PageHeader: () => <header />,
}));

const { DetailShell } = await import("../detail-shell");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const buttonNamed = (label: string) =>
	[...(view?.container.querySelectorAll("button") ?? [])].find((b) =>
		b.textContent?.startsWith(label),
	) as HTMLButtonElement;

describe("DetailShell secondary actions (LESE-421.2)", () => {
	it("sets a tonal action with a hint apart from the plain outline ones", async () => {
		view = await render(
			<DetailShell
				cover={null}
				title="Hickman"
				primaryAction={{ label: "Continue", onClick: vi.fn() }}
				secondaryActions={[
					{ label: "Show in library", onClick: vi.fn() },
					{ label: "Download all", hint: "12 books", isTonal: true, onClick: vi.fn() },
				]}
			/>,
		);
		const plain = buttonNamed("Show in library");
		const download = buttonNamed("Download all");
		expect(download.textContent).toBe("Download all12 books");
		expect(download.className).not.toBe(plain.className);
		expect(download.className).toContain("bg-secondary");
		expect(plain.className).not.toContain("bg-secondary");
	});
});
