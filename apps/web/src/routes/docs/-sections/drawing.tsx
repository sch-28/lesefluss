import { Link } from "@tanstack/react-router";
import { PenLine } from "lucide-react";
import type { DocsSection } from "./shared";

const linkClass = "text-foreground underline decoration-border hover:decoration-foreground/50";

function Content() {
	return (
		<div className="space-y-4 text-muted-foreground leading-relaxed">
			<p>
				In a PDF or a comic you can draw on the pages: underline, circle, mark up a panel or write a
				short note next to it. Tap the pen,{" "}
				<strong className="text-foreground">Draw on pages</strong>, in the reader's header. Tap{" "}
				<strong className="text-foreground">Done</strong> or go back to stop. Drawing never changes
				the book's file.
			</p>

			<h4 className="font-semibold text-foreground">Drawing and moving</h4>
			<ul className="list-inside list-disc space-y-2 text-sm">
				<li>One finger draws; two fingers move and zoom the page.</li>
				<li>With a pen or stylus, the pen draws and a finger moves the page.</li>
				<li>The arrows by the tools turn the page while you draw.</li>
				<li>With a mouse, drag to draw. Hold Space, or use the middle button, to move the page.</li>
			</ul>

			<h4 className="font-semibold text-foreground">The tools</h4>
			<p className="text-sm">
				Pen, <strong className="text-foreground">Marker</strong> (wide, see-through strokes),
				Eraser, Rectangle, Circle, Arrow and Note, each in six colours and three widths.{" "}
				<strong className="text-foreground">Select</strong> picks a drawing to move, recolour, edit
				or delete. Undo and Redo work while you draw. To highlight a PDF's text instead, see{" "}
				<Link to="/docs" search={{ tab: "pdf-text" }} className={linkClass}>
					PDF text and highlights
				</Link>
				.
			</p>

			<h4 className="font-semibold text-foreground">Finding, hiding and exporting</h4>
			<ul className="list-inside list-disc space-y-2 text-sm">
				<li>
					<strong className="text-foreground">Contents and annotations</strong>, in the reader's
					header or its <strong className="text-foreground">⋯</strong> menu, has a{" "}
					<strong className="text-foreground">Drawings</strong> tab with every page you drew on. Tap
					one to go there, or delete its drawings.
				</li>
				<li>
					<strong className="text-foreground">Hide drawings</strong> there, or in the header while
					drawing, hides them on all your devices until you show them again.
				</li>
				<li>
					<strong className="text-foreground">Export</strong> in the Drawings tab, or{" "}
					<strong className="text-foreground">Export with drawings</strong> in the book's menu in
					the library, makes a new PDF with your drawings in it.
				</li>
				<li>Signed in, drawings sync to your other devices. Backups include them.</li>
			</ul>
		</div>
	);
}

export const drawingSection: DocsSection = {
	id: "drawing",
	title: "Drawing on Pages",
	icon: PenLine,
	Content,
};
