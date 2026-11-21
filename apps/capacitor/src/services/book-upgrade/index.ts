export { projectImageAnchors } from "./images";
export { matchOriginal, type OriginalMatch } from "./match";
export {
	runUpgradePipeline,
	UPGRADE_STEPS,
	type UpgradeInput,
	type UpgradeResult,
} from "./pipeline";
export {
	canReimport,
	type ReimportRefusal,
	type ReimportResult,
	type ReimportStage,
	reimportBook,
} from "./reimport";
export type { UpgradeStep, UpgradeTrigger } from "./steps";
export {
	findUpgradeTarget,
	type UpgradeTarget,
	upgradeFromCatalog,
	upgradeFromReimport,
	upgradeOnOpen,
	wantsUpgradeOnOpen,
} from "./triggers";
