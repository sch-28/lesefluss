import type React from "react";
import { ToggleRow } from "../../../components/app-shell/toggle-row";
import { ThemeCards } from "../../../components/appearance-pickers";
import { useTheme } from "../../../contexts/theme-context";
import { useAppearanceSettings } from "../../../hooks/use-appearance-settings";
import { themesFor } from "../../../theme/registry";
import { StepHeader } from "../step-header";

const ThemeStep: React.FC = () => {
	const { selectedTheme, activeSide, isEinkMode, setTheme } = useTheme();
	const { setEinkMode } = useAppearanceSettings();

	return (
		<div>
			<StepHeader
				title="Pick a theme"
				description="Tap to preview. More light and dark themes, and System, are in Settings > Appearance."
			/>

			<div className="mt-6">
				<ThemeCards
					themes={themesFor(activeSide)}
					value={selectedTheme}
					onChange={setTheme}
					disabled={isEinkMode}
				/>
			</div>

			<div className="mt-6 rounded-lg border border-border">
				<ToggleRow
					id="onboarding-eink-mode"
					title="E-ink display"
					subtitle="Reading on an e-reader? No animations, black on white, pages turn instantly."
					checked={isEinkMode}
					onCheckedChange={setEinkMode}
				/>
			</div>
		</div>
	);
};

export default ThemeStep;
