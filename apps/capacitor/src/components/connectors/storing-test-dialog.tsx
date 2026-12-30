import { AnimatedHeight } from "@lesefluss/ui/animated-height";
import { BusyLabel } from "@lesefluss/ui/busy-label";
import { Button } from "@lesefluss/ui/button";
import { useMutation } from "@tanstack/react-query";
import type React from "react";
import { useState } from "react";
import { CONNECTOR_KIND_LABEL, type Connection } from "../../services/connectors/connections";
import { IN_BROWSER } from "../../services/connectors/web-connections";
import {
	probeWriteAccess,
	WRITE_ACCESS_TEXT,
	type WriteProbe,
	writeAccess,
} from "../../services/connectors/write-access";
import { SheetOrDialog } from "../sheet-or-dialog";
import { CorsRule, TestOutcome } from "./connection-sheet";

const ACCESS_DETAIL: Record<keyof typeof WRITE_ACCESS_TEXT, string> = {
	"store-and-remove": "Lesefluss stored a test file in this folder and removed it again.",
	"store-only":
		"Lesefluss stored a test file but could not remove it. Moving books away from here would leave their files behind.",
	"read-only": "The keys may read this folder but not store files in it.",
};

/** Stores a test file in the connection's folder and removes it; the result stays on this device. */
export const StoringTestDialog: React.FC<{
	connection: Connection | null;
	onClose: () => void;
}> = ({ connection, onClose }) => {
	const probe = useMutation<WriteProbe, Error, Connection>({ mutationFn: probeWriteAccess });
	// The last outcome stays while testing again, so the button below it does not jump.
	const [result, setResult] = useState<WriteProbe | null>(null);
	const access = writeAccess.use(connection?.id ?? "");
	const shown = result ? (result.ok ? result.access : null) : access !== "untested" ? access : null;
	return (
		<SheetOrDialog
			open={connection !== null}
			onOpenChange={(next) => {
				if (next) return;
				probe.reset();
				setResult(null);
				onClose();
			}}
			title={connection ? `Test storing books in ${connection.label}` : ""}
			aside={
				connection
					? `${CONNECTOR_KIND_LABEL[connection.kind]} · ${connection.displayHost}`
					: undefined
			}
		>
			<div className="flex flex-col gap-4 overflow-y-auto px-4 pb-6">
				<p className="m-0 text-muted-foreground text-sm">
					Stores a small file named .lesefluss-write-test in this connection&apos;s folder, then
					removes it. The result is kept on this device only.
				</p>
				<AnimatedHeight className="flex flex-col gap-4">
					{shown && (
						<TestOutcome
							result={
								shown === "read-only"
									? {
											ok: false,
											part: "permission",
											detail: `${WRITE_ACCESS_TEXT[shown]}. ${ACCESS_DETAIL[shown]}`,
										}
									: { ok: true, detail: `${WRITE_ACCESS_TEXT[shown]}. ${ACCESS_DETAIL[shown]}` }
							}
						/>
					)}
					{result && !result.ok && <TestOutcome result={result} />}
					{IN_BROWSER && result && !result.ok && result.corsWrite && <CorsRule write />}
				</AnimatedHeight>
				<div className="flex justify-end">
					<Button
						className="w-full md:w-fit"
						disabled={!connection || probe.isPending}
						onClick={() => connection && probe.mutate(connection, { onSuccess: setResult })}
					>
						<BusyLabel
							isBusy={probe.isPending}
							label={shown || result ? "Test again" : "Test storing books"}
							busyLabel="Testing…"
						/>
					</Button>
				</div>
			</div>
		</SheetOrDialog>
	);
};
