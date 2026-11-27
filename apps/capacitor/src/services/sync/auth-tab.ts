import { Capacitor, type PluginListenerHandle, registerPlugin } from "@capacitor/core";

/** How an Auth Tab ended; `url` only with "ok". */
export type AuthTabResult = {
	status: "ok" | "canceled" | "verification-failed" | "unknown";
	url?: string;
};

interface AuthTabPlugin {
	/** `opened: false` when the default browser has no Auth Tab. */
	open(options: { url: string; redirectHost: string; redirectPath: string }): Promise<{
		opened: boolean;
	}>;
	addListener(
		event: "result",
		listener: (result: AuthTabResult) => void,
	): Promise<PluginListenerHandle>;
}

/** androidx.browser's Auth Tab (AuthTabPlugin.java): Android only. */
export const AuthTab =
	Capacitor.getPlatform() === "android" ? registerPlugin<AuthTabPlugin>("AuthTab") : null;
