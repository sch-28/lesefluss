import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DesktopSettings } from "./bridge";
import { getDesktopBridge } from "./index";

const SETTINGS_KEY = ["desktop", "settings"] as const;
const STATUS_KEY = ["desktop", "status"] as const;

function bridge() {
	const desktop = getDesktopBridge();
	if (!desktop) throw new Error("desktop settings: not in the desktop app");
	return desktop;
}

/** Settings › Desktop: what is stored, and what the desktop allows (tray, shortcut). */
export function useDesktopSettings() {
	const queryClient = useQueryClient();
	const settings = useQuery({ queryKey: SETTINGS_KEY, queryFn: () => bridge().settings.get() });
	const status = useQuery({ queryKey: STATUS_KEY, queryFn: () => bridge().settings.status() });
	const save = useMutation({
		mutationFn: (patch: Partial<DesktopSettings>) => bridge().settings.set(patch),
		onMutate: async (patch) => {
			await queryClient.cancelQueries({ queryKey: SETTINGS_KEY });
			const before = queryClient.getQueryData<DesktopSettings>(SETTINGS_KEY);
			// The shortcut waits for the main process: it may refuse it.
			if (before && patch.toggleHotkey === undefined) {
				queryClient.setQueryData(SETTINGS_KEY, { ...before, ...patch });
			}
			return { before };
		},
		onError: (_err, _patch, context) => {
			if (context?.before) queryClient.setQueryData(SETTINGS_KEY, context.before);
		},
		onSuccess: (next) => queryClient.setQueryData(SETTINGS_KEY, next),
		onSettled: () => queryClient.invalidateQueries({ queryKey: STATUS_KEY }),
	});
	const appMenu = useMutation({
		mutationFn: (enabled: boolean) => bridge().settings.setAppMenu(enabled),
		onSettled: () => queryClient.invalidateQueries({ queryKey: STATUS_KEY }),
	});
	return {
		settings: settings.data,
		status: status.data,
		save: save.mutateAsync,
		setAppMenu: appMenu.mutateAsync,
		/** The switch's new value while the entry is written, so it does not flip back meanwhile. */
		appMenuPending: appMenu.isPending ? appMenu.variables : undefined,
	};
}
