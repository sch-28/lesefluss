import type React from "react";
import { ToggleRow } from "../../../components/app-shell/toggle-row";
import { ModeSwitch, ThemeCards } from "../../../components/appearance-pickers";
import { useTheme } from "../../../contexts/theme-context";
import { useAppearanceSettings } from "../../../hooks/use-appearance-settings";
import { themesFor } from "../../../theme/registry";
import { StepHeader } from "../step-header";

const ThemeStep: React.FC = () => {
	const { selectedTheme, activeSide, appearanceMode, isEinkMode, setTheme, setAppearanceMode } =
		useTheme();
	const { setEinkMode } = useAppearanceSettings();

	return (
		<div>
			<StepHeader
				title="Pick a theme"
				description="Light, dark, or System to follow your device. Tap a theme to preview it; more are in Settings > Appearance."
			/>

			<div className="mt-6 flex flex-col gap-4">
				<ModeSwitch value={appearanceMode} onChange={setAppearanceMode} disabled={isEinkMode} />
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
