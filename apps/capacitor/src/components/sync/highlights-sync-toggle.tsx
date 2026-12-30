import type { OwnHighlightShare, OwnHighlightSharesResponse } from "@lesefluss/core";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { toast } from "@/components/toast";
import { useSyncContext } from "@/contexts/sync-context";
import { queryHooks } from "@/services/db/hooks";
import { socialKeys } from "@/services/db/hooks/query-keys";
import { profileHighlightsClient, unshareAll } from "@/services/social/profile-highlights";
import {
	asksServerHighlightShares,
	getServerSharesHighlights,
} from "@/services/sync/server-shares";

/**
 * The Highlights row of "What syncs". Stopping highlight sync leaves the server's
 * copies behind, so highlights shared with friends would stay up without their
 * owner able to change them: turning it off unshares them first, after a confirm.
 */
export function HighlightsSyncToggle() {
	const { isLoggedIn } = useSyncContext();
	const { data: settings } = queryHooks.useSettings();
	const saveSettings = queryHooks.useSaveSettings();
	const client = useQueryClient();
	const [shares, setShares] = useState<OwnHighlightShare[] | null>(null);
	const [isBusy, setIsBusy] = useState(false);

	const invalidate = () => {
		void client.invalidateQueries({ queryKey: socialKeys.highlightShares });
		void client.invalidateQueries({ queryKey: socialKeys.profileViews });
		void client.invalidateQueries({ queryKey: socialKeys.feed });
	};

	const turnOff = async () => {
		// A server without highlight sharing holds none, and would refuse the lookup.
		if (!isLoggedIn || !asksServerHighlightShares(await getServerSharesHighlights())) {
			return saveSettings.mutate({ syncHighlights: false });
		}
		setIsBusy(true);
		try {
			const own = await client.fetchQuery({
				queryKey: socialKeys.highlightShares,
				queryFn: profileHighlightsClient.list,
				staleTime: 0,
			});
			if (own.shares.length === 0) saveSettings.mutate({ syncHighlights: false });
			else setShares(own.shares);
		} catch {
			// Offline: a list known to be empty is enough, nothing would be left up.
			const known = client.getQueryData<OwnHighlightSharesResponse>(socialKeys.highlightShares);
			if (known?.shares.length === 0) saveSettings.mutate({ syncHighlights: false });
			else toast.error("Couldn't check your shared highlights. Try again when you're online.");
		} finally {
			setIsBusy(false);
		}
	};

	const unshareAndTurnOff = async () => {
		if (!shares) return;
		setIsBusy(true);
		try {
			await unshareAll(shares);
			saveSettings.mutate({ syncHighlights: false });
		} catch {
			toast.error("Couldn't remove your shared highlights. Highlight sync stays on.");
		} finally {
			invalidate();
			setShares(null);
			setIsBusy(false);
		}
	};

	const count = shares?.length ?? 0;
	return (
		<>
			<ToggleRow
				title="Highlights"
				subtitle="Highlights and notes inside books"
				checked={settings?.syncHighlights ?? true}
				disabled={isBusy}
				onCheckedChange={(v) =>
					v ? saveSettings.mutate({ syncHighlights: true }) : void turnOff()
				}
			/>
			<ConfirmDialog
				open={shares !== null}
				onOpenChange={(open) => !open && !isBusy && setShares(null)}
				title="Stop syncing highlights?"
				description={`You've shared ${count === 1 ? "1 highlight" : `${count} highlights`} with friends. ${count === 1 ? "It" : "They"} will be permanently removed from your profile and your friends' feeds.`}
				confirmLabel="Remove and stop"
				destructive
				onConfirm={() => void unshareAndTurnOff()}
			/>
		</>
	);
}
