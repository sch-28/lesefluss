/// <reference types="vite/client" />

interface ImportMetaEnv {
	readonly VITE_SYNC_URL?: string;
	readonly VITE_CATALOG_URL?: string;
	readonly VITE_WEB_BUILD?: string;
	readonly VITE_APP_VARIANT?: string;
}

// Declare CSS modules
declare module "*.css" {
	const content: Record<string, string>;
	export default content;
}
