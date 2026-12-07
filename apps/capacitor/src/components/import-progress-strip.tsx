import { Progress } from "@lesefluss/ui/progress";
import { NOTICE_ACTION_CLASS } from "./notice-bar";
import { PageContainer } from "./page-container";

/** The 2 px import line: determinate with a percentage, else a running stripe. */
export function ImportProgressLine({ progress }: { progress: number }) {
	if (progress > 0) {
		return <Progress value={progress} className="h-0.5 rounded-none" aria-label="Importing" />;
	}
	return (
		<div className="h-0.5 overflow-hidden bg-muted">
			<div className="h-full w-1/3 animate-[indeterminate-progress_1.2s_ease-in-out_infinite] bg-primary" />
		</div>
	);
}

export function importNoticeText({
	isLarge,
	progress,
	position,
	total,
}: {
	isLarge: boolean;
	progress: number;
	position?: number;
	total?: number;
}): string {
	const count = total && total > 1 ? ` (${position} of ${total})` : "";
	const percent = progress > 0 ? `, ${progress}%` : "";
	return `Importing${isLarge ? " a large file" : ""}${count}${percent}`;
}

/** The status line under it that names the import and stops it. */
export function ImportNotice({ text, onCancel }: { text: string; onCancel: () => void }) {
	return (
		<div role="status" className="border-border border-b bg-muted/60 text-sm">
			<PageContainer width="grid" className="flex items-center gap-3 px-4 py-3">
				<span className="flex-1 text-muted-foreground">{text}</span>
				<button type="button" onClick={onCancel} className={NOTICE_ACTION_CLASS}>
					Cancel
				</button>
			</PageContainer>
		</div>
	);
}
