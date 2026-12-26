import { handleClaimFailureMessage, handleFromInput, validateHandle } from "@lesefluss/core";
import { BusyLabel } from "@lesefluss/ui/busy-label";
import { Button } from "@lesefluss/ui/button";
import { Input, InputHitArea } from "@lesefluss/ui/input";
import { cn } from "@lesefluss/ui/utils";
import type React from "react";
import { useState } from "react";
import { useIsOnline } from "@/services/social/cache";
import {
	addByHandleErrorMessage,
	addByHandleMessage,
	useAddFriendByHandle,
} from "@/services/social/friends";

type Feedback = { text: string; isError: boolean };

/** Sends a friend request to an exact handle; there is deliberately no search or suggestion list. */
export function AddByHandleField({ className }: { className?: string }) {
	const isOnline = useIsOnline();
	const add = useAddFriendByHandle();
	const [typed, setTyped] = useState("");
	const [feedback, setFeedback] = useState<Feedback | null>(null);
	const handle = handleFromInput(typed);

	const submit = (e: React.FormEvent) => {
		e.preventDefault();
		if (handle === "" || add.isPending) return;
		if (!validateHandle(handle).ok) {
			setFeedback({ text: handleClaimFailureMessage("invalid"), isError: true });
			return;
		}
		add.mutate(handle, {
			onSuccess: (result) => {
				const isError = result.outcome === "own_handle";
				if (!isError) setTyped("");
				if (result.outcome === "now_friends") return;
				setFeedback({ text: addByHandleMessage(result), isError });
			},
			onError: (err) => setFeedback({ text: addByHandleErrorMessage(err), isError: true }),
		});
	};

	return (
		<form onSubmit={submit} className={cn("space-y-2", className)}>
			<div className="flex gap-2">
				<div className="relative min-w-0 flex-1">
					<span className="pointer-events-none absolute top-1/2 left-3 z-10 -translate-y-1/2 text-muted-foreground text-sm">
						@
					</span>
					<InputHitArea>
						<Input
							value={typed}
							onChange={(e) => {
								setTyped(e.target.value);
								setFeedback(null);
							}}
							placeholder="handle"
							aria-label="Friend's handle"
							autoCapitalize="none"
							autoCorrect="off"
							spellCheck={false}
							enterKeyHint="send"
							className="pl-7"
						/>
					</InputHitArea>
				</div>
				<Button
					type="submit"
					variant="outline"
					disabled={handle === "" || !isOnline || add.isPending}
				>
					<BusyLabel isBusy={add.isPending} label="Add" busyLabel="Adding…" />
				</Button>
			</div>
			{feedback && (
				<p
					role="status"
					className={cn(
						"m-0 text-xs",
						feedback.isError ? "text-destructive" : "text-muted-foreground",
					)}
				>
					{feedback.text}
				</p>
			)}
		</form>
	);
}
