import { Button } from "@lesefluss/ui/button";
import { cn } from "@lesefluss/ui/utils";
import { HardDrive, Pencil, Trash2 } from "lucide-react";
import { CONNECTOR_KIND_LABEL, type Connection } from "../../services/connectors/connections";
import {
	KEYS_READ_BACK,
	KEYS_STAY_IN_TAB,
	SECURE_STORE_AVAILABLE,
} from "../../services/connectors/secure-store";
import { IN_BROWSER } from "../../services/connectors/web-connections";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_SUB } from "../list-row";

/** A connection row's height: its label and two lines under it. */
export const CONNECTION_ROW_HEIGHT = "4.25rem";

export function ConnectionRow({
	connection: c,
	onSetUp,
	onEdit,
	onFromDevice,
	onRemove,
	onForget,
}: {
	connection: Connection;
	onSetUp: () => void;
	onEdit: () => void;
	onFromDevice: () => void;
	onRemove: () => void;
	onForget: () => void;
}) {
	const canSetUpHere = SECURE_STORE_AVAILABLE && (!IN_BROWSER || c.kind === "s3");
	const canSetUp = !c.connectedHere && canSetUpHere;
	return (
		<div className={cn(LIST_ROW, "pr-1")} data-testid="connection-row">
			<HardDrive className="shrink-0 text-muted-foreground" />
			<div className="min-w-0 flex-1">
				<div className={cn("truncate", LIST_ROW_LABEL)}>{c.label}</div>
				<div className={cn("truncate", LIST_ROW_SUB)}>
					{CONNECTOR_KIND_LABEL[c.kind]} · {c.displayHost}
					{c.plainHttp && " · unencrypted"}
				</div>
				<div className={cn(LIST_ROW_SUB, c.connectedHere ? "text-success" : undefined)}>
					{connectedText(c)}
				</div>
			</div>
			{KEYS_STAY_IN_TAB && c.connectedHere && (
				<Button variant="ghost" size="sm" onClick={onForget}>
					Forget keys
				</Button>
			)}
			{c.connectedHere && canSetUpHere && KEYS_READ_BACK && (
				<Button variant="ghost" size="icon" aria-label={`Edit ${c.label}`} onClick={onEdit}>
					<Pencil />
				</Button>
			)}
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
			<Button variant="ghost" size="icon" aria-label={`Remove ${c.label}`} onClick={onRemove}>
				<Trash2 />
			</Button>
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
