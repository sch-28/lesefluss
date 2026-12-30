import { useCallback, useState } from "react";
import { DEFAULT_DRAW_STYLE, type DrawStyle, DrawStyleSchema } from "./mark-model";

const STYLE_KEY = "lesefluss:draw-style";

/** The tool, colour and width last picked on this device; one never picked is absent and follows the default. */
function storedStyle(): Partial<DrawStyle> {
	try {
		const stored = JSON.parse(localStorage.getItem(STYLE_KEY) ?? "null");
		const parsed = DrawStyleSchema.partial().safeParse(stored);
		return parsed.success ? parsed.data : {};
	} catch {
		return {};
	}
}

function keepStyle(style: Partial<DrawStyle>) {
	try {
		localStorage.setItem(STYLE_KEY, JSON.stringify(style));
	} catch {
		// without storage the next drawing starts from the default
	}
}

/** The drawing's style. `lendText` picks the text tool until a tool is picked or `giveBack`; the kept tool stays. */
export function useDrawStyle() {
	const [kept, setKept] = useState(storedStyle);
	const [isTextLent, setTextLent] = useState(false);
	const chosen = { ...DEFAULT_DRAW_STYLE, ...kept };
	const style: DrawStyle = isTextLent ? { ...chosen, tool: "text" } : chosen;
	return {
		style,
		change(patch: Partial<DrawStyle>) {
			if (patch.tool) setTextLent(false);
			const next = { ...kept, ...patch };
			setKept(next);
			keepStyle(next);
		},
		lendText: () => setTextLent(true),
		giveBack: useCallback(() => setTextLent(false), []),
	};
}
