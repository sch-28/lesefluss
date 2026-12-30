import { Palette } from "lucide-react";
import type { DocsSection } from "./shared";

function Content() {
	return (
		<div className="space-y-4 text-muted-foreground leading-relaxed">
			<p>
				Lesefluss has a light side and a dark side, each with its own theme. Choose both under{" "}
				<strong className="text-foreground">Settings → Appearance</strong>.
			</p>

			<h4 className="font-semibold text-foreground">Light, dark or both</h4>
			<ul className="list-inside list-disc space-y-2 text-sm">
				<li>
					<strong className="text-foreground">Mode</strong> picks which side shows: always Light,
					always Dark, <strong className="text-foreground">System</strong> to follow your device, or
					Scheduled to go dark between two times you set. The mode is kept on each device.
				</li>
				<li>
					Under <strong className="text-foreground">Light theme</strong> and{" "}
					<strong className="text-foreground">Dark theme</strong>, tap a card to use it on that
					side.
				</li>
				<li>
					While reading, <strong className="text-foreground">Aa</strong> in the reader's header has
					the same Light, Dark and System switch, so you can change it without leaving the book.
				</li>
				<li>
					<strong className="text-foreground">Reset theme to default</strong> brings back System
					mode and the default themes, with Undo right after. Your own themes stay.
				</li>
			</ul>

			<h4 className="font-semibold text-foreground">Your own themes</h4>
			<p className="text-sm">
				<strong className="text-foreground">New theme</strong> at the end of either side opens the
				editor, where you set the background, text and the other colours. If the text would be hard
				to read, the editor warns you. A theme's menu can edit, duplicate, export or delete it.{" "}
				<strong className="text-foreground">Export</strong> saves a{" "}
				<code className="text-foreground">.lesefluss-theme.json</code> file for someone else, and{" "}
				<strong className="text-foreground">Import theme</strong> in Appearance adds one without
				switching to it. Signed in, your own themes sync to your other devices.
			</p>
		</div>
	);
}

export const themesSection: DocsSection = {
	id: "themes",
	title: "Themes",
	icon: Palette,
	Content,
};
