// What the app may ask of the desktop shell. One implementation per shell lives
// beside this file; code outside it goes through getDesktopBridge() in ./index.ts.

/** Mirrors WindowFrame in apps/desktop/src/shared/ipc-contract.ts. */
export type WindowFrame =
	| { frame: "system" }
	| { frame: "custom"; controls: "all" | "close" | "native" };

export type WindowControls = {
	frame: WindowFrame;
	minimize(): Promise<void>;
	toggleMaximize(): Promise<void>;
	close(): Promise<void>;
	isMaximized(): Promise<boolean>;
	onMaximizeChange(handler: (isMaximized: boolean) => void): () => void;
};

/** One call per DbDriver method; runs in the main process's database worker (LESE-126.2). */
export type DesktopDb = {
	call(
		op: string,
		sql?: string,
		params?: unknown[],
	): Promise<Record<string, unknown>[] | undefined>;
};

/** lesefluss:// links handed to the app by the shell (LESE-126.3). */
/**
 * Subscribe with onOpenUrl before the first getCurrent: the shell holds links until
 * getCurrent, then sends each later one to the subscribers there are.
 */
export type DesktopDeepLink = {
	/** The links that started the app or arrived while it loaded; empty after the first call. */
	getCurrent(): Promise<string[]>;
	onOpenUrl(handler: (urls: string[]) => void): () => void;
};

/** Credentials, encrypted by the OS keyring in the main process (LESE-126.4). */
export type DesktopSecrets = {
	get(key: string): Promise<string | null>;
	/** Rejects with an error naming E_NO_KEYRING when the computer has no keyring. */
	set(key: string, value: string): Promise<void>;
	remove(key: string): Promise<void>;
	clear(): Promise<void>;
};

export type DesktopBridge = {
	platform: "linux" | "windows";
	db: DesktopDb;
	secrets: DesktopSecrets;
	deepLink: DesktopDeepLink;
	openExternal(url: string): Promise<void>;
	window: WindowControls;
};
