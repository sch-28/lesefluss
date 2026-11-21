import { Button } from "@lesefluss/ui/button";
import type { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import type { PositionController } from "../position/controller";

type Props = {
	browsing: boolean;
	controller: PositionController | undefined;
	paginationStyle: "scroll" | "page";
	appearance: Pick<
		ReturnType<typeof useAppearanceSettings>,
		"setPaginationStyle" | "adjustFontSize"
	>;
};

export function ReaderNav({ browsing, controller, paginationStyle, appearance }: Props) {
	return (
		<nav className="flex items-center justify-center gap-3 pt-3" aria-label="Layout">
			{browsing && (
				<>
					<Button variant="outline" onClick={() => controller?.back()}>
						Back
					</Button>
					<Button variant="outline" onClick={() => controller?.readFromHere()}>
						Read from here
					</Button>
				</>
			)}
			<Button
				variant="outline"
				onClick={() =>
					appearance.setPaginationStyle(paginationStyle === "page" ? "scroll" : "page")
				}
			>
				{paginationStyle === "page" ? "Scroll layout" : "Page layout"}
			</Button>
			<Button
				variant="outline"
				aria-label="Smaller text"
				onClick={() => appearance.adjustFontSize(-2)}
			>
				A−
			</Button>
			<Button
				variant="outline"
				aria-label="Larger text"
				onClick={() => appearance.adjustFontSize(2)}
			>
				A+
			</Button>
		</nav>
	);
}
