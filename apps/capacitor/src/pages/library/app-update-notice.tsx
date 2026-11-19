import { NoticeBar } from "../../components/notice-bar";
import {
	useDismissWithheldNotice,
	useWithheldBooks,
} from "../../services/db/hooks/use-withheld-books";

export function useWithheldNotice(enabled: boolean) {
	const { count = 0, dismissedAt = 0 } = useWithheldBooks(enabled).data ?? {};
	const { mutate } = useDismissWithheldNotice();
	return {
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
