import { Button } from "@lesefluss/ui/button";
import { RefreshCw, Store } from "lucide-react";
import { NoticeBar } from "../../components/notice-bar";
import { forceUpdate } from "../../services/app-update";
import {
	useDismissWithheldNotice,
	useWithheldBooks,
} from "../../services/db/hooks/use-withheld-books";
import { isFirstLoad } from "../../services/query-client";
import { PLAY_STORE_URL } from "../../services/store-links";
import { hasUndismissedWithheld } from "../../services/sync/withheld-books";
import { openLink } from "../../utils/open-link";
import { IS_WEB } from "../../utils/platform";

/**
 * The count is local and account-scoped (cleared on native sign-out, and on the web
 * once the session check finds nobody), so the library can wait for it without
 * waiting on the session: the bar never pushes shown books down.
 */
export function useWithheldNotice() {
	const query = useWithheldBooks();
	const withheld = query.data ?? { count: 0, ids: [], dismissedAt: 0, dismissedIds: [] };
	const { mutate } = useDismissWithheldNotice();
	return {
		isLoading: isFirstLoad(query),
		withheldBookCount: withheld.count,
		hasNewWithheld: hasUndismissedWithheld(withheld),
		dismiss: () => mutate(withheld),
	};
}

const needs = (count: number) =>
	count === 1 ? "One book in your account needs" : `${count} books in your account need`;

/** A browser runs the build its service worker holds until the new one is activated; the app updates through the store. */
function updateApp(): void {
	if (IS_WEB) void forceUpdate();
	else openLink(PLAY_STORE_URL, { nativeTarget: "system" });
}

const UPDATE_LABEL = IS_WEB ? "Reload to update" : "Update in the Play Store";

export function AppUpdateNotice({ count, onDismiss }: { count: number; onDismiss: () => void }) {
	return (
		<NoticeBar onDismiss={onDismiss} role="status">
			{needs(count)} a newer version of Lesefluss to open here.{" "}
			<button
				type="button"
				onClick={updateApp}
				className="relative font-medium text-primary underline-offset-4 before:absolute before:-inset-x-1 before:-inset-y-3 before:content-[''] hover:underline"
			>
				{UPDATE_LABEL}
			</button>
		</NoticeBar>
	);
}

/** The empty library's text when every book of the account is withheld from this build. */
export function withheldOnlyCopy(count: number) {
	return {
		title:
			count === 1 ? "Update Lesefluss to open your book" : "Update Lesefluss to open your books",
		body: `${needs(count)} a newer version of Lesefluss to open here. Nothing is lost: update and ${count === 1 ? "it shows" : "they show"} up.`,
	};
}

export function UpdateAppButton() {
	return (
		<Button variant="outline" onClick={updateApp}>
			{IS_WEB ? <RefreshCw className="size-4" /> : <Store className="size-4" />}
			{UPDATE_LABEL}
		</Button>
	);
}
