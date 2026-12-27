import type { ProfileHighlight } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { Flag } from "lucide-react";
import { formatDayKey } from "@/utils/date-utils";
import { SharedHighlightQuote } from "./shared-highlight-quote";
import { SocialSection } from "./social-ui";

/**
 * The profile's "Shared highlights", newest first as the server sends them. The
 * section is absent for a friend who hides it, so nothing shows then.
 */
export function ProfileHighlights({
	highlights,
	isOwn,
	onReport,
}: {
	highlights: readonly ProfileHighlight[] | undefined;
	isOwn: boolean;
	/** Absent on the own profile and its preview. */
	onReport?: (highlight: ProfileHighlight) => void;
}) {
	if (!highlights || (highlights.length === 0 && !isOwn)) return null;
	return (
		<SocialSection title="Shared highlights">
			{highlights.length === 0 ? (
				<p className="m-0 py-4 text-center text-muted-foreground text-sm">
					Share a highlight from any book.
				</p>
			) : (
				<ul className="m-0 flex list-none flex-col gap-3 p-0">
					{highlights.map((h) => (
						<li key={h.highlightId}>
							<SharedHighlightQuote
								snippet={h.snippet}
								note={h.note}
								isSpoiler={h.isSpoiler}
								title={h.book.title}
								author={h.book.author}
							/>
							<div className="mt-1 flex min-h-8 items-center justify-between gap-2 px-1">
								<span className="text-2xs text-muted-foreground">
									{h.sharedOn ? `Shared ${formatDayKey(h.sharedOn)}` : ""}
								</span>
								{onReport && (
									<Button
										variant="ghost"
										size="sm"
										className="text-muted-foreground"
										onClick={() => onReport(h)}
									>
										<Flag />
										Report
									</Button>
								)}
							</div>
						</li>
					))}
				</ul>
			)}
		</SocialSection>
	);
}
