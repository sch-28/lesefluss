import { useCallback, useState } from "react";
import { DEFAULT_DRAW_STYLE, type DrawStyle, DrawStyleSchema } from "./mark-model";

const STYLE_KEY = "lesefluss:draw-style";

/** The last tool, colour and width, kept on this device. */
function storedStyle(): DrawStyle {
	try {
		const parsed = DrawStyleSchema.safeParse(JSON.parse(localStorage.getItem(STYLE_KEY) ?? "null"));
		return parsed.success ? parsed.data : DEFAULT_DRAW_STYLE;
	} catch {
		return DEFAULT_DRAW_STYLE;
	}
}

function keepStyle(style: DrawStyle) {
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
	const style: DrawStyle = isTextLent ? { ...kept, tool: "text" } : kept;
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
