import { Button } from "@lesefluss/ui/button";
import { cn } from "@lesefluss/ui/utils";
import { RefreshCw, Store } from "lucide-react";
import { useState } from "react";
import { NoticeAction, NoticeBar } from "../../components/notice-bar";
import { forceUpdate } from "../../services/app-update";
import {
	useDismissServerOlderNotice,
	useServerOlder,
} from "../../services/db/hooks/use-server-older";
import {
	useDismissWithheldNotice,
	useWithheldBooks,
} from "../../services/db/hooks/use-withheld-books";
import { isFirstLoad } from "../../services/query-client";
import { PLAY_STORE_URL } from "../../services/store-links";
import { hasUndismissedWithheld } from "../../services/sync/withheld-books";
import { openLink } from "../../utils/open-link";
import { IS_DESKTOP, IS_WEB } from "../../utils/platform";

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

/** Stored like the withheld count, so the library waits for it and the bar never pushes books down. */
export function useServerOlderNotice() {
	const query = useServerOlder();
	const { mutate } = useDismissServerOlderNotice();
	return {
		isLoading: isFirstLoad(query),
		isShown: !!query.data?.isOlder && !query.data.isDismissed,
		dismiss: () => mutate(),
	};
}

export function ServerOlderNotice({ onDismiss }: { onDismiss: () => void }) {
	return (
		<NoticeBar onDismiss={onDismiss} role="status">
			Your sync server runs an older version of Lesefluss, so sync is paused. Everything stays on
			this device and syncs once the server is updated.
		</NoticeBar>
	);
}

const needs = (count: number) =>
	count === 1 ? "One book in your account needs" : `${count} books in your account need`;

const UPDATE_LABEL = IS_WEB ? "Reload to update" : "Update in the Play Store";
const RELOADING_LABEL = "Reloading…";

/**
 * A browser runs the build its service worker holds until the new one is activated (up to a 15 s install wait); the app updates through the store.
 * The desktop app has no update action yet: `update` is null there.
 */
function useUpdateApp() {
	const [reloading, setReloading] = useState(false);
	const update = () => {
		if (!IS_WEB) return openLink(PLAY_STORE_URL, { nativeTarget: "system" });
		setReloading(true);
		forceUpdate().finally(() => setReloading(false));
	};
	return {
		update: IS_DESKTOP ? null : update,
		reloading,
		label: reloading ? RELOADING_LABEL : UPDATE_LABEL,
	};
}

export function AppUpdateNotice({ count, onDismiss }: { count: number; onDismiss: () => void }) {
	const { update, reloading, label } = useUpdateApp();
	return (
		<NoticeBar onDismiss={onDismiss} role="status">
			{needs(count)} a newer version of Lesefluss to open here.
			{update && (
				<>
					{" "}
					<NoticeAction onClick={update} disabled={reloading}>
						{label}
					</NoticeAction>
				</>
			)}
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
	const { update, reloading, label } = useUpdateApp();
	if (!update) return null;
	return (
		<Button variant="outline" onClick={update} disabled={reloading} aria-label={label}>
			{IS_WEB ? <RefreshCw /> : <Store />}
			{/* Both labels in one cell: the centered button keeps its width when the label switches. */}
			<span className="grid">
				<span className={cn("[grid-area:1/1]", reloading && "invisible")}>{UPDATE_LABEL}</span>
				<span className={cn("[grid-area:1/1]", !reloading && "invisible")}>{RELOADING_LABEL}</span>
			</span>
		</Button>
	);
}
