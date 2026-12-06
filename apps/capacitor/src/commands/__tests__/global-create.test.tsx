import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../test/render";
import type { Command } from "../registry";

const navigate = vi.fn();
let registered: Command[] = [];

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ navigate }) }));
vi.mock("../../hooks/use-continue-reading", () => ({ useContinueReading: () => null }));
vi.mock("../registry", () => ({
	useRegisterCommands: (commands: Command[]) => {
		registered = commands;
	},
}));

const { useGlobalCommands } = await import("../global");

function Host() {
	useGlobalCommands();
	return null;
}

let rendered: Rendered | undefined;
afterEach(() => {
	rendered?.unmount();
	navigate.mockClear();
});

describe("global create commands (LESE-369)", () => {
	it("open the New collection, series and smart shelf pages from the palette", async () => {
		rendered = await render(<Host />);
		const run = (title: string) => {
			const command = registered.find((c) => c.title === title);
			if (!command) throw new Error(`no command "${title}"`);
			command.run();
			return navigate.mock.lastCall?.[0];
		};
		expect(run("New collection")).toEqual({ href: "/tabs/library/collections/new" });
		expect(run("New series")).toEqual({ href: "/tabs/library/collections/new?series=true" });
		expect(run("New smart shelf")).toEqual({ href: "/tabs/library/shelves/new" });
	});
});
