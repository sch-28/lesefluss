import { Capacitor, registerPlugin } from "@capacitor/core";
import { openLink } from "../../utils/open-link";
import { translateUrl } from "./lookup-text";

type TranslateAppPlugin = { open(options: { text: string }): Promise<{ opened: boolean }> };

const TranslateApp =
	Capacitor.getPlatform() === "android" ? registerPlugin<TranslateAppPlugin>("TranslateApp") : null;

/** The installed translate app on Android; the Google Translate page without one, on a shell built before the plugin, and on web and desktop. */
export async function openTranslation(text: string): Promise<void> {
	// Without the plugin the page opens at once, inside the tap's user activation.
	const opened =
		!!TranslateApp &&
		(await TranslateApp.open({ text }).then(
			(result) => result.opened,
			() => false,
		));
	if (!opened) openLink(translateUrl(text));
}
