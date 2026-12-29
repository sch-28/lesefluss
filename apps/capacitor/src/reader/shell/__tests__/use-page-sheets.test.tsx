import { act } from "react";
import { expect, it } from "vitest";
import { render } from "@/test/render";
import { AmbienceContext } from "../ambience-context";
import { type PageSheets, usePageSheets } from "../use-page-sheets";

let sheets: PageSheets;
function Probe({ isOpen }: { isOpen: boolean }) {
	sheets = usePageSheets(isOpen, false);
	return null;
}
const ui = (isOpen: boolean, isMixerOpen = false) => (
	<AmbienceContext.Provider value={{ isMixerOpen, openMixer: () => {} }}>
		<Probe isOpen={isOpen} />
	</AmbienceContext.Provider>
);

it("the pages are free once open, with no sheet, appearance or ambient mixer over them (LESE-441)", async () => {
	const view = await render(ui(false));
	expect(sheets.isFree).toBe(false);
	await view.rerender(ui(true));
	expect(sheets.isFree).toBe(true);
	await view.rerender(ui(true, true));
	expect(sheets.isFree, "the mixer").toBe(false);
	await view.rerender(ui(true));
	act(() => sheets.open("search"));
	expect(sheets.isFree, "a sheet").toBe(false);
	act(() => sheets.close());
	expect(sheets.isFree).toBe(true);
	act(() => sheets.open("appearance"));
	expect(sheets.isFree, "appearance").toBe(false);
});
