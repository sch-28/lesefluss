import { Button } from "@lesefluss/ui/button";
import { cn } from "@lesefluss/ui/utils";
import {
	HardDrive,
	HardDriveUpload,
	KeyRound,
	MoreHorizontal,
	Pencil,
	Share2,
	Trash2,
} from "lucide-react";
import { useState } from "react";
import { CONNECTOR_KIND_LABEL, type Connection } from "../../services/connectors/connections";
import {
	KEYS_READ_BACK,
	KEYS_STAY_IN_TAB,
	SECURE_STORE_AVAILABLE,
} from "../../services/connectors/secure-store";
import { IN_BROWSER } from "../../services/connectors/web-connections";
import { type WriteAccess, writeAccess } from "../../services/connectors/write-access";
import { ActionSheet, type ActionSheetItem } from "../action-sheet";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_SUB } from "../list-row";

const STORING_ROW_TEXT: Record<Exclude<WriteAccess, "untested">, string> = {
	"store-and-remove": "can store books",
	"store-only": "can store, can't remove",
	"read-only": "read only",
};

/** A connection row's height: its label and two lines under it. */
export const CONNECTION_ROW_HEIGHT = "4.25rem";

/** Who shared a received connection, as its rows say it; null for her own. */
export function sharedByText(c: Pick<Connection, "sharedBy" | "sharedByName">): string | null {
	if (!c.sharedBy) return null;
	return `Shared by ${c.sharedByName ?? "a friend"}`;
}

export function ConnectionRow({
	connection: c,
	onSetUp,
	onEdit,
	onFromDevice,
	onRemove,
	onForget,
	onShare,
	onTestStoring,
}: {
	connection: Connection;
	onSetUp: () => void;
	onEdit: () => void;
	onFromDevice: () => void;
	onRemove: () => void;
	onForget: () => void;
	/** Only for her own connection, set up here, against a server that shares. */
	onShare?: () => void;
	onTestStoring: () => void;
}) {
	const sharedBy = sharedByText(c);
	const access = writeAccess.use(c.id);
	const canTestStoring = c.kind === "s3" && !sharedBy && c.connectedHere;
	const [menuOpen, setMenuOpen] = useState(false);
	const canSetUpHere = SECURE_STORE_AVAILABLE && (!IN_BROWSER || c.kind === "s3");
	const canSetUp = !c.connectedHere && canSetUpHere;
	const remove: ActionSheetItem = {
		label: "Remove",
		icon: Trash2,
		onSelect: onRemove,
		destructive: true,
	};
	const items: ActionSheetItem[] = [
		...(c.connectedHere && canSetUpHere && KEYS_READ_BACK
			? [{ label: "Edit", icon: Pencil, onSelect: onEdit }]
			: []),
		...(onShare && !sharedBy && c.connectedHere
			? [{ label: "Share with someone", icon: Share2, onSelect: onShare }]
			: []),
		...(canTestStoring
			? [{ label: "Test storing books", icon: HardDriveUpload, onSelect: onTestStoring }]
			: []),
		...(KEYS_STAY_IN_TAB && c.connectedHere
			? [{ label: "Forget keys", icon: KeyRound, onSelect: onForget }]
			: []),
		remove,
	];
	return (
		<div className={cn(LIST_ROW, "flex-wrap pr-1")} data-testid="connection-row">
			<HardDrive className="shrink-0 text-muted-foreground" />
			{/* Below this width the actions take a line of their own, so the label and "Shared by" stay readable. */}
			<div className="min-w-[11rem] flex-1">
				<div className={cn("truncate", LIST_ROW_LABEL)}>{c.label}</div>
				<div className={cn("truncate", LIST_ROW_SUB)}>
					{sharedBy && `${sharedBy} · `}
					{CONNECTOR_KIND_LABEL[c.kind]} · {c.displayHost}
					{c.plainHttp && " · unencrypted"}
				</div>
				<div className={LIST_ROW_SUB}>
					<span className={c.connectedHere ? "text-success" : undefined}>{connectedText(c)}</span>
					{canTestStoring && access !== "untested" && ` · ${STORING_ROW_TEXT[access]}`}
				</div>
			</div>
			<div className="ml-auto flex shrink-0 items-center">
				{canSetUp && (
					<>
						<Button variant="ghost" size="sm" onClick={onFromDevice}>
							Get from device
						</Button>
						<Button variant="ghost" size="sm" onClick={onSetUp}>
							Set up
						</Button>
					</>
				)}
				{items.length === 1 ? (
					<Button variant="ghost" size="icon" aria-label={`Remove ${c.label}`} onClick={onRemove}>
						<Trash2 />
					</Button>
				) : (
					<Button variant="ghost" size="icon" onClick={() => setMenuOpen(true)}>
						<MoreHorizontal />
						<span className="sr-only">More for {c.label}</span>
					</Button>
				)}
			</div>
			<ActionSheet open={menuOpen} onOpenChange={setMenuOpen} title={c.label} items={items} />
		</div>
	);
}

function connectedText(c: Connection): string {
	if (!c.connectedHere) return "Not connected here";
	if (!KEYS_STAY_IN_TAB) return "Connected on this device";
	return c.keysRemembered
		? "Connected · keys remembered on this browser"
		: "Connected · keys kept until this tab closes";
}
