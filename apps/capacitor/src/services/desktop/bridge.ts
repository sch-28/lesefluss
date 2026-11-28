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

export type DesktopBridge = {
	platform: "linux" | "windows";
	db: DesktopDb;
	openExternal(url: string): Promise<void>;
	window: WindowControls;
};
