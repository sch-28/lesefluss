import { NoticeBar } from "../../components/notice-bar";
import {
	useDismissWithheldNotice,
	useWithheldBooks,
} from "../../services/db/hooks/use-withheld-books";
import { isFirstLoad } from "../../services/query-client";

/**
 * The count is local and account-scoped (cleared on native sign-out, and on the web
 * once the session check finds nobody), so the library can wait for it without
 * waiting on the session: the bar never pushes shown books down.
 */
export function useWithheldNotice() {
	const query = useWithheldBooks();
	const { count = 0, dismissedAt = 0 } = query.data ?? {};
	const { mutate } = useDismissWithheldNotice();
	return {
		isLoading: isFirstLoad(query),
		withheldBookCount: count,
		dismissedWithheldCount: dismissedAt,
		dismiss: () => mutate(count),
	};
}

export function AppUpdateNotice({ count, onDismiss }: { count: number; onDismiss: () => void }) {
	return (
		<NoticeBar onDismiss={onDismiss}>
			{count === 1 ? "One book in your account needs" : `${count} books in your account need`} an
			app update to open on this device. Update Lesefluss to see {count === 1 ? "it" : "them"} here.
		</NoticeBar>
	);
}
