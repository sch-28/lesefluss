import type { DrawnPage, PageSize } from "./page-renderer";

/**
 * A fixed-layout text page laid out at its own size in a frame that can run
 * nothing and reach nothing: `sandbox=""` (no scripts, a unique origin, no
 * navigation) over a document whose only resources are data: URLs and whose
 * own CSP blocks every load. The frame takes no input, so taps and zoom stay
 * the page view's. It is scaled to whatever box it is put in.
 */
export function drawTextPage(html: string, size: PageSize, scale: number): DrawnPage {
	const box = document.createElement("div");
	box.style.overflow = "hidden";
	box.style.position = "relative";
	if (!hasText(html)) box.dataset.pictureOnly = "";
	const frame = document.createElement("iframe");
	frame.setAttribute("sandbox", "");
	frame.setAttribute("referrerpolicy", "no-referrer");
	frame.setAttribute("tabindex", "-1");
	frame.setAttribute("aria-hidden", "true");
	frame.title = "";
	Object.assign(frame.style, {
		position: "absolute",
		left: "0",
		top: "0",
		width: `${size.width}px`,
		height: `${size.height}px`,
		border: "0",
		pointerEvents: "none",
		transformOrigin: "0 0",
		// ui-rules-allow: hex-colour -- a text page lies on white paper in every theme, as a PDF page does
		background: "#ffffff",
	});
	frame.srcdoc = html;
	box.appendChild(frame);
	const fit = () => {
		const width = box.clientWidth;
		if (width > 0) frame.style.transform = `scale(${width / size.width})`;
	};
	const observer = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : null;
	observer?.observe(box);
	const release = () => {
		observer?.disconnect();
		frame.srcdoc = "";
		frame.remove();
	};
	return { element: box, scale, anyScale: true, release };
}

/** Read from the html, since a sandboxed frame's document cannot be reached. */
function hasText(html: string): boolean {
	const body = new DOMParser().parseFromString(html, "text/html").body;
	return (body?.textContent ?? "").trim().length > 0;
}
