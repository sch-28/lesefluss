/// <reference types="vite/client" />

interface ImportMetaEnv {
	readonly VITE_SYNC_URL?: string;
	readonly VITE_CATALOG_URL?: string;
	readonly VITE_WEB_BUILD?: string;
	readonly VITE_APP_VARIANT?: string;
	/** "1" exposes the perf hooks in a production build (scripts/perf-fingerprint). */
	readonly VITE_PERF_HOOKS?: string;
}

// Declare CSS modules
declare module "*.css" {
	const content: Record<string, string>;
	export default content;
}
