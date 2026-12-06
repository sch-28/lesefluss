import { systemAnnouncesCopy } from "@/services/device-info";
import { copyToClipboard } from "@/utils/clipboard";
import { toast } from "./toast";

/** Copies and says so, unless the system shows its own clipboard chip (LESE-372). */
export async function copyWithToast(
	text: string,
	copied: string,
	failed: string,
): Promise<boolean> {
	if (!(await copyToClipboard(text))) {
		toast.error(failed);
		return false;
	}
	if (!(await systemAnnouncesCopy())) toast.success(copied);
	return true;
}
