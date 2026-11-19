import type React from "react";
import { useEffect } from "react";
import {
	InstallGuide,
	type InstallGuideKind,
	installGuideActions,
} from "@/components/install-guide/install-guide";
import { useOnboardingFooter } from "../footer-context";

/** Before any import: books added in a Safari tab stay behind when the user later adds the app to the Home Screen. */
const InstallStep: React.FC<{ kind: InstallGuideKind }> = ({ kind }) => {
	const { next, setFooter } = useOnboardingFooter();

	useEffect(() => {
		setFooter(installGuideActions(kind, next));
	}, [kind, next, setFooter]);

	return <InstallGuide kind={kind} />;
};

export default InstallStep;
