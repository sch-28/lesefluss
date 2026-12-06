import type { SocialIdentity } from "@lesefluss/core";
import { type PairCode, pairOwnKeyRefused, parsePairInput } from "@lesefluss/core/pairing";
import { Button } from "@lesefluss/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@lesefluss/ui/field";
import { Input, InputHitArea } from "@lesefluss/ui/input";
import { IdentityCardBox } from "@lesefluss/ui/social-avatar";
import { cn } from "@lesefluss/ui/utils";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { CircleAlert, CircleCheck, Loader2 } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { LIST_CARD } from "@/components/card";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { Modal } from "@/components/modal";
import { QrCode } from "@/components/qr-code";
import { toast } from "@/components/toast";
import { useSyncContext } from "@/contexts/sync-context-value";
import {
	CONNECTOR_KIND_LABEL,
	type Connection,
	testSavedConnection,
} from "@/services/connectors/connections";
import { KEYS_STAY_IN_TAB } from "@/services/connectors/secure-store";
import type { TestResult } from "@/services/connectors/types";
import { connectorKeys } from "@/services/db/hooks/query-keys";
import {
	acceptedPairOrigins,
	getPairEngine,
	PairSession,
	type PairState,
	pairDeviceName,
	pairLinkOrigin,
	planAll,
	type ReceivePlan,
	type ReceiveResult,
	receiveDeps,
	replaceText,
	saveReceived,
	serverPairTransport,
} from "@/services/pairing";
import { ownUserId } from "@/services/social/profile";
import { scheduleSyncPush } from "@/services/sync";
import { serverNow } from "@/services/sync/server-clock";
import { formatCountdown } from "@/utils/date-utils";
import { formatCount } from "@/utils/format-number";
import { PAIR_ACTIONS, type ShareDraft, ShareSetup, shareable, sharePlan } from "./share-setup";
import { StorageOffNote } from "./storage-off-note";
import { WarningLine } from "./warning-line";

export type PairStart =
	| { mode: "choose" }
	| { mode: "show" }
	| { mode: "enter"; code?: PairCode }
	/** To a friend's account; `preselect` shares only that connection unless she picks more. */
	| { mode: "share"; preselect?: string };
type RunStart = Exclude<PairStart, { mode: "choose" }>;
type Peer = SocialIdentity | null;

const MUTED = "m-0 text-center text-muted-foreground text-sm";

const connectionCount = (n: number) =>
	`${formatCount(n)} ${n === 1 ? "connection" : "connections"}`;

function toggle(set: React.Dispatch<React.SetStateAction<Set<string>>>, id: string, on: boolean) {
	set((prev) => {
		const next = new Set(prev);
		if (on) next.add(id);
		else next.delete(id);
		return next;
	});
}

function RefusedRow({ label, problem }: { label: string; problem: string }) {
	return (
		<div className={cn(LIST_ROW, "flex-col items-start gap-0")}>
			<span className={LIST_ROW_LABEL}>{label}</span>
			<span className={LIST_ROW_SUB}>{problem}</span>
		</div>
	);
}

/**
 * Connects another device signed in to the same account and hands it this
 * device's connections, keys included, end to end encrypted (LESE-364).
 */
export function PairDialog({
	start,
	connections,
	onClose,
}: {
	start: PairStart | null;
	connections: Connection[];
	onClose: () => void;
}) {
	const { isLoggedIn, isSessionResolved } = useSyncContext();
	const navigate = useNavigate();
	// A new run per open and per "New code".
	const [run, setRun] = useState(0);
	const [picked, setPicked] = useState<RunStart | null>(null);
	// The account behind a friend's code, once the relay named it.
	const [sender, setSender] = useState<Peer>(null);
	const lastShare = useRef<ShareDraft | null>(null);
	const open = start !== null;
	const runStart = start?.mode === "choose" ? picked : start;
	const sharing = runStart?.mode === "share";
	const close = () => {
		setPicked(null);
		setSender(null);
		lastShare.current = null;
		onClose();
	};

	let body: React.ReactNode;
	if (!open) body = null;
	else if (!isSessionResolved) body = <Waiting text="Checking your account…" />;
	else if (!isLoggedIn) {
		body = (
			<>
				<p className={MUTED}>
					{sharing
						? "Sign in first to share with a friend."
						: "Sign in first. Your own devices connect with one account; a friend's storage comes to the account you sign in with."}
				</p>
				<div className={PAIR_ACTIONS}>
					<Button
						onClick={() => {
							close();
							void navigate({ to: "/tabs/settings/sync" });
						}}
					>
						Sign in
					</Button>
				</div>
			</>
		);
	} else if (!getPairEngine()) {
		body = (
			<p className={MUTED}>
				{sharing
					? "Update the desktop app to share with someone."
					: "Update the desktop app to connect another device."}
			</p>
		);
	} else if (!runStart) {
		body = (
			<>
				<p className={MUTED}>
					Show a code here and scan it with the other device, or enter the code your other device or
					friend shows.
				</p>
				<div className={PAIR_ACTIONS}>
					<Button variant="outline" onClick={() => setPicked({ mode: "enter" })}>
						Enter a code
					</Button>
					<Button onClick={() => setPicked({ mode: "show" })}>Show a code</Button>
				</div>
			</>
		);
	} else {
		body = (
			<PairRun
				key={`${run}-${runStart.mode}-${runStart.mode === "enter" ? (runStart.code?.sid ?? "") : ""}`}
				start={runStart}
				connections={connections}
				lastShare={lastShare}
				onNewCode={() => setRun((n) => n + 1)}
				onSender={setSender}
				onClose={close}
			/>
		);
	}

	return (
		<Modal
			open={open}
			onOpenChange={(next) => {
				if (!next) close();
			}}
			title={
				sharing
					? "Share with someone"
					: sender
						? `Storage from ${sender.name}`
						: "Connect another device"
			}
			description={
				sharing
					? "Only a friend can use the code. Your keys go to them end to end encrypted; Lesefluss cannot read them."
					: sender
						? "Keys come end to end encrypted; Lesefluss cannot read them."
						: PAIR_DESCRIPTION
			}
		>
			{body}
		</Modal>
	);
}

const PAIR_DESCRIPTION =
	"Connect your devices signed in to one account, or receive storage a friend shares with you. Keys travel end to end encrypted; Lesefluss cannot read them.";

function PairRun({
	start,
	connections,
	lastShare,
	onNewCode,
	onSender,
	onClose,
}: {
	start: RunStart;
	connections: Connection[];
	/** The draft of the run before, so "New code" does not ask for the keys again. */
	lastShare: { current: ShareDraft | null };
	onNewCode: () => void;
	onSender: (peer: Peer) => void;
	onClose: () => void;
}) {
	const [code, setCode] = useState<PairCode | null>(
		start.mode === "enter" ? (start.code ?? null) : null,
	);
	const [share, setShare] = useState<ShareDraft | null>(null);
	if (start.mode === "enter" && !code) return <EnterCode onCode={setCode} />;
	if (start.mode === "share" && !share) {
		const own = shareable(connections);
		const preselected = own.some((c) => c.id === start.preselect);
		return (
			<ShareSetup
				connections={connections}
				initial={
					lastShare.current ?? {
						chosen: preselected && start.preselect ? [start.preselect] : own.map((c) => c.id),
						key: "own",
						typed: {},
					}
				}
				submitLabel="Show code"
				testWith={keyTester()}
				checkOwnKey={ownKeyChecker()}
				onSubmit={(draft) => {
					lastShare.current = draft;
					setShare(draft);
				}}
			/>
		);
	}
	return (
		<PairSessionView
			key={code?.sid ?? "show"}
			showing={start.mode === "show" || start.mode === "share"}
			code={code}
			share={share}
			connections={connections}
			onNewCode={onNewCode}
			onSender={onSender}
			onClose={onClose}
		/>
	);
}

/** An older desktop preload has no testWith; Test is hidden there. */
function keyTester() {
	const engine = getPairEngine();
	if (typeof engine?.testWith !== "function") return undefined;
	return engine.testWith.bind(engine);
}

/** An older desktop preload has no checkOwnKey; the engine then refuses an own key at sending. */
function ownKeyChecker() {
	const engine = getPairEngine();
	if (typeof engine?.checkOwnKey !== "function") return undefined;
	return engine.checkOwnKey.bind(engine);
}

/** One session for its whole life: mounted once a code exists or one is to be shown. */
function PairSessionView({
	showing,
	code,
	share,
	connections,
	onNewCode,
	onSender,
	onClose,
}: {
	showing: boolean;
	code: PairCode | null;
	/** The sender's choice when sharing with a friend; null between one account's devices. */
	share: ShareDraft | null;
	connections: Connection[];
	onNewCode: () => void;
	onSender: (peer: Peer) => void;
	onClose: () => void;
}) {
	const engine = getPairEngine();
	const session = useMemo(
		() =>
			engine
				? new PairSession({
						engine,
						transport: serverPairTransport,
						linkOrigin: pairLinkOrigin(),
						ownUserId,
					})
				: null,
		[engine],
	);
	const [saved, setSaved] = useState<ReceiveResult[] | null>(null);
	const state = useSyncExternalStore(
		(listener) => session?.subscribe(listener) ?? (() => {}),
		() => session?.current ?? ({ step: "starting" } as PairState),
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: showing and code are fixed for this mount (keyed by the code)
	useEffect(() => {
		if (!session) return;
		if (showing) void session.show(share ? "account" : "self");
		else if (code) void session.join(code);
		// Leaving the dialog at any point ends the pairing on both devices.
		return () => void session.cancel();
	}, [session]);

	const statePeer = "peer" in state ? state.peer : null;
	// Kept past the states that carry it, so the end still names them.
	const lastPeer = useRef<Peer>(null);
	if (statePeer) lastPeer.current = statePeer;
	const peer = lastPeer.current;
	useEffect(() => {
		if (!showing && peer) onSender(peer);
	}, [showing, peer, onSender]);

	if (!session || !engine) return null;
	// Saving ends the session; the results stay up.
	if (saved) return <Saved results={saved} onClose={onClose} />;

	switch (state.step) {
		case "starting":
			return <Waiting text={showing ? "Getting a code…" : "Connecting…"} />;
		case "showing":
			return <ShowCode state={state} session={session} toFriend={share !== null} />;
		case "confirm-sender":
			return <ConfirmSender peer={state.peer} session={session} />;
		case "check":
			return (
				<CheckWord
					word={state.checkWord}
					peer={state.peer}
					sending={share ? sharePlan(share, connections).items.map((i) => i.label) : null}
					session={session}
				/>
			);
		case "waiting-peer":
			return <Waiting text={`Waiting for ${peerOr(peer, "the other device")} to confirm…`} />;
		case "paired":
			if (share) {
				return <ShareSend draft={share} connections={connections} peer={peer} session={session} />;
			}
			if (peer) return <Waiting text={`Waiting for ${peer.name} to send…`} />;
			return <SendOrWait connections={connections} session={session} />;
		case "sent":
			return (
				<Waiting text={`Sent. Waiting for ${peerOr(peer, "the other device")} to save them…`} />
			);
		case "received":
			return (
				<Review
					items={state.connections.items}
					device={state.connections.device}
					handle={state.handle}
					peer={state.peer}
					session={session}
					onSaved={setSaved}
				/>
			);
		case "ended":
			return (
				<Ended
					state={state}
					showing={showing}
					peer={peer}
					onNewCode={onNewCode}
					onClose={onClose}
				/>
			);
	}
}

function Waiting({ text }: { text: string }) {
	return (
		<p className={`${MUTED} flex items-center justify-center gap-2`} role="status">
			<Loader2 className="size-4 animate-spin" /> {text}
		</p>
	);
}

function EnterCode({ onCode }: { onCode: (code: PairCode) => void }) {
	const id = useId();
	const [text, setText] = useState("");
	const [error, setError] = useState<string | null>(null);
	const submit = () => {
		const code = parsePairInput(text, acceptedPairOrigins());
		if (!code) setError("That is not a code from Connect another device");
		else onCode(code);
	};
	return (
		<form
			className="flex flex-col gap-3"
			onSubmit={(e) => {
				e.preventDefault();
				submit();
			}}
		>
			<Field>
				<FieldLabel htmlFor={id}>Code or link</FieldLabel>
				<InputHitArea>
					<Input
						id={id}
						value={text}
						autoComplete="off"
						autoCapitalize="characters"
						spellCheck={false}
						placeholder="ABCD-EFGH-…"
						onChange={(e) => {
							setText(e.target.value);
							setError(null);
						}}
					/>
				</InputHitArea>
				{error ? (
					<FieldError>{error}</FieldError>
				) : (
					<FieldDescription>
						On the other device: Settings, Your storage, Connect another device, Show a code. Or the
						code a friend shares with you.
					</FieldDescription>
				)}
			</Field>
			<div className={PAIR_ACTIONS}>
				<Button type="submit" disabled={!text.trim()}>
					Connect
				</Button>
			</div>
		</form>
	);
}

function ShowCode({
	state,
	session,
	toFriend,
}: {
	state: Extract<PairState, { step: "showing" }>;
	session: PairSession;
	toFriend: boolean;
}) {
	const [now, setNow] = useState(serverNow);
	useEffect(() => {
		const timer = setInterval(() => {
			setNow(serverNow());
			session.expireIfDue();
		}, 1_000);
		return () => clearInterval(timer);
	}, [session]);
	return (
		<div className="flex flex-col items-center gap-3">
			<QrCode value={state.link} label="QR code to connect the other device" testId="pair-qr" />
			<p className="m-0 text-center font-mono text-lg tracking-[0.1em]" data-testid="pair-code">
				{state.typed}
			</p>
			<p className={MUTED}>
				{toFriend
					? "Your friend scans it with their camera, or types the code under Settings, Your storage, Connect another device, Enter a code."
					: "Scan it with the other device's camera, or type the code there under Settings, Your storage, Connect another device, Enter a code."}
			</p>
			<p className={MUTED} aria-live="off">
				Works for {formatCountdown(state.expiresAt - now)}
			</p>
		</div>
	);
}

function CheckWord({
	word,
	peer,
	sending,
	session,
}: {
	word: string;
	peer: Peer;
	/** The labels the sender is about to share; null on the receiving side. */
	sending: string[] | null;
	session: PairSession;
}) {
	return (
		<div className="flex flex-col gap-3">
			{peer && (
				<>
					<IdentityCardBox name={peer.name} handle={peer.handle} avatarUrl={peer.avatarUrl} />
					{sending && (
						<p className="m-0 text-sm">
							You're sending {peer.name}: {sending.join(", ")}
						</p>
					)}
				</>
			)}
			<p className="m-0 text-center text-sm">
				{peer
					? `Does ${peer.name}'s screen show these words?`
					: "Does the other device show these words?"}
			</p>
			<p className="m-0 text-center font-semibold text-2xl" data-testid="pair-check-word">
				{word}
			</p>
			<p className={MUTED}>If not, someone else may be in between. Say No and start again.</p>
			<div className={PAIR_ACTIONS}>
				<Button variant="outline" onClick={() => void session.confirm(false)}>
					No
				</Button>
				<Button onClick={() => void session.confirm(true)}>
					{sending ? "Yes, send" : "Yes, they match"}
				</Button>
			</div>
		</div>
	);
}

/** A friend's code: who shares is shown before this device answers it. */
function ConfirmSender({ peer, session }: { peer: SocialIdentity; session: PairSession }) {
	return (
		<div className="flex flex-col gap-3">
			<IdentityCardBox name={peer.name} handle={peer.handle} avatarUrl={peer.avatarUrl} />
			<p className="m-0 text-sm">
				{peer.name} wants to share storage with you. Continue only if you expect it.
			</p>
			<div className={PAIR_ACTIONS}>
				<Button variant="outline" onClick={() => void session.acceptSender(false)}>
					No
				</Button>
				<Button onClick={() => void session.acceptSender(true)}>Continue</Button>
			</div>
		</div>
	);
}

type ShareSendPhase =
	| { kind: "sending" }
	| { kind: "declined" }
	| { kind: "own-key"; ids: string[]; draft: ShareDraft }
	| { kind: "failed" };

/** Sends what was chosen before the code as soon as both said the words match. */
function ShareSend({
	draft,
	connections,
	peer,
	session,
}: {
	draft: ShareDraft;
	connections: Connection[];
	peer: Peer;
	session: PairSession;
}) {
	const [phase, setPhase] = useState<ShareSendPhase>({ kind: "sending" });
	const started = useRef(false);
	const last = useRef(draft);
	const send = async (next: ShareDraft) => {
		last.current = next;
		setPhase({ kind: "sending" });
		const plan = sharePlan(next, connections);
		try {
			const sent = await session.send(plan.items, pairDeviceName(), plan.credentials);
			if (!sent) setPhase({ kind: "declined" });
		} catch (err) {
			const ids = pairOwnKeyRefused(err);
			if (ids) setPhase({ kind: "own-key", ids, draft: next });
			else setPhase({ kind: "failed" });
		}
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: sends once per pairing; StrictMode re-runs effects
	useEffect(() => {
		if (started.current) return;
		started.current = true;
		void send(draft);
	}, []);

	switch (phase.kind) {
		case "sending":
			return <Waiting text={`Sending to ${peerOr(peer, "your friend")}…`} />;
		case "own-key":
			return (
				<>
					<p className={MUTED} role="status">
						{capitalize(peerOr(peer, "your friend"))} is waiting. Enter another key, or share yours.
					</p>
					<ShareSetup
						key={phase.ids.join()}
						connections={connections}
						initial={phase.draft}
						ownKeyAt={phase.ids}
						submitLabel="Send"
						testWith={keyTester()}
						checkOwnKey={ownKeyChecker()}
						onSubmit={(next) => void send(next)}
					/>
				</>
			);
		case "declined":
			return (
				<div className="flex flex-col gap-3">
					<p className={MUTED} role="status">
						Nothing was sent.
					</p>
					<div className={PAIR_ACTIONS}>
						<Button variant="outline" onClick={() => void session.cancel()}>
							Cancel
						</Button>
						<Button onClick={() => void send(last.current)}>Send again</Button>
					</div>
				</div>
			);
		case "failed":
			return (
				<div className="flex flex-col gap-3">
					<p className="m-0 text-center text-destructive text-sm" role="alert">
						Could not send. Nothing was sent.
					</p>
					<div className={PAIR_ACTIONS}>
						<Button variant="outline" onClick={() => void session.cancel()}>
							Close
						</Button>
					</div>
				</div>
			);
	}
}

function SendOrWait({ connections, session }: { connections: Connection[]; session: PairSession }) {
	const sendable = connections.filter((c) => c.connectedHere);
	const [chosen, setChosen] = useState<Set<string>>(() => new Set(sendable.map((c) => c.id)));
	const [busy, setBusy] = useState(false);
	const send = async () => {
		setBusy(true);
		try {
			const items = sendable
				.filter((c) => chosen.has(c.id))
				.map((c) => ({ id: c.id, label: c.label }));
			if (!(await session.send(items, pairDeviceName()))) toast.info("Nothing was sent");
		} catch (err) {
			toast.error(err instanceof Error && err.message ? err.message : "Could not send");
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="flex flex-col gap-3">
			<p className="m-0 text-center text-sm text-success">Connected.</p>
			{sendable.length > 0 ? (
				<>
					<p className="m-0 text-sm">Send these connections to the other device:</p>
					<div className="flex flex-col">
						{sendable.map((c) => (
							<ToggleRow
								key={c.id}
								title={c.label}
								subtitle={`${CONNECTOR_KIND_LABEL[c.kind]} · ${c.displayHost}`}
								checked={chosen.has(c.id)}
								onCheckedChange={(on) => toggle(setChosen, c.id, on)}
							/>
						))}
					</div>
					<div className={PAIR_ACTIONS}>
						<Button disabled={busy || chosen.size === 0} onClick={() => void send()}>
							Send {connectionCount(chosen.size)}
						</Button>
					</div>
					<p className={MUTED}>Or wait here for the other device to send its connections.</p>
				</>
			) : (
				<Waiting text="Waiting for the other device to send its connections…" />
			)}
		</div>
	);
}

type Offer = Extract<
	Extract<PairState, { step: "received" }>["connections"]["items"][number],
	{ ok: true }
>["connection"];

function Review({
	items,
	device,
	handle,
	peer,
	session,
	onSaved,
}: {
	items: Extract<PairState, { step: "received" }>["connections"]["items"];
	device: string;
	handle: string;
	peer: Peer;
	session: PairSession;
	onSaved: (results: ReceiveResult[]) => void;
}) {
	const qc = useQueryClient();
	const engine = getPairEngine();
	const offered = useMemo(
		() => items.flatMap((item) => (item.ok ? [item.connection] : [])),
		[items],
	);
	const [plans, setPlans] = useState<Map<string, ReceivePlan> | null>(null);
	const [chosen, setChosen] = useState<Set<string>>(new Set());
	const [plainHttp, setPlainHttp] = useState<Set<string>>(new Set());
	const [replace, setReplace] = useState<Set<string>>(new Set());
	const [remember, setRemember] = useState(false);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		if (!engine) return;
		void planAll(offered, receiveDeps(engine, handle, peer?.name ?? null)).then((next) => {
			setPlans(next);
			setChosen(
				new Set(offered.filter((o) => next.get(o.id)?.kind !== "refused").map((o) => o.id)),
			);
		});
	}, [engine, handle, offered, peer]);

	if (!engine || !plans) return <Waiting text="Checking what arrived…" />;

	const save = async () => {
		setBusy(true);
		const picked = offered.filter((o) => chosen.has(o.id));
		const saved = await saveReceived(
			picked.map((o) => ({
				offered: o,
				plainHttpConfirmed: plainHttp.has(o.id),
				replaceConfirmed: replace.has(o.id),
			})),
			remember,
			receiveDeps(engine, handle, peer?.name ?? null),
		);
		onSaved(saved);
		await session.done();
		scheduleSyncPush();
		await qc.invalidateQueries({ queryKey: connectorKeys.all });
	};

	const refusedItems = items.filter((item) => !item.ok);
	const blocked = (o: Offer) =>
		(o.plainHttp && !plainHttp.has(o.id)) ||
		(plans.get(o.id)?.kind === "replace" && !replace.has(o.id));
	const ready = offered.filter((o) => chosen.has(o.id) && !blocked(o));

	return (
		<div className="flex flex-col gap-3">
			<p className="m-0 text-sm">
				{peer ? `From ${peer.name}` : `From the ${device || "other device"}`}. Pick what to keep on
				this device:
			</p>
			{offered.map((o) => {
				const plan = plans.get(o.id);
				const where = `${CONNECTOR_KIND_LABEL[o.kind]} · ${o.displayHost}${o.plainHttp ? " · unencrypted" : ""}`;
				const subtitle = peer
					? `Shared by ${peer.name} · ${o.access === "other-key" ? "a key made for you" : "their own key"} · ${where}`
					: where;
				if (plan?.kind === "refused") {
					return <RefusedRow key={o.id} label={o.label} problem={plan.problem} />;
				}
				return (
					<div key={o.id} className={LIST_CARD}>
						<ToggleRow
							title={o.label}
							subtitle={subtitle}
							checked={chosen.has(o.id)}
							onCheckedChange={(on) => toggle(setChosen, o.id, on)}
						/>
						{chosen.has(o.id) && plan?.kind === "replace" && (
							<ToggleRow
								title="Replace the setup on this device"
								subtitle={replaceText(plan)}
								checked={replace.has(o.id)}
								onCheckedChange={(on) => toggle(setReplace, o.id, on)}
							/>
						)}
						{chosen.has(o.id) && o.plainHttp && (
							<div role="alert" className="flex flex-col gap-1 bg-warning/10">
								<WarningLine className="px-4 pt-3">
									Plain http is not encrypted: anyone on the network can read your
									{o.kind === "s3" ? " keys" : " password"} and your books.
								</WarningLine>
								<ToggleRow
									title="Send over plain http"
									subtitle="Only on a network you trust"
									checked={plainHttp.has(o.id)}
									onCheckedChange={(on) => toggle(setPlainHttp, o.id, on)}
								/>
							</div>
						)}
					</div>
				);
			})}
			{refusedItems.map((item, i) =>
				item.ok ? null : (
					// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, and a refused item may have no id
					<RefusedRow key={`refused-${i}`} label={item.label} problem={item.problem} />
				),
			)}
			{KEYS_STAY_IN_TAB && (
				<ToggleRow
					title="Remember keys on this browser"
					subtitle={
						remember
							? "Kept until you forget them; anyone using this browser profile can read them"
							: "Kept until this tab closes"
					}
					checked={remember}
					onCheckedChange={setRemember}
				/>
			)}
			<div className={PAIR_ACTIONS}>
				<Button variant="outline" disabled={busy} onClick={() => void session.cancel()}>
					Cancel
				</Button>
				<Button disabled={busy || ready.length === 0} onClick={() => void save()}>
					{busy ? <Loader2 className="animate-spin" /> : null}
					Save {connectionCount(ready.length)}
				</Button>
			</div>
		</div>
	);
}

/** Each saved connection is tested right away, so a wrong key shows here and not at the next import. */
function Saved({ results, onClose }: { results: ReceiveResult[]; onClose: () => void }) {
	const [tests, setTests] = useState<Map<string, TestResult>>(new Map());
	useEffect(() => {
		let live = true;
		for (const result of results) {
			if (!result.ok) continue;
			void testSavedConnection(result.id).then((test) => {
				if (live) setTests((prev) => new Map(prev).set(result.id, test));
			});
		}
		return () => {
			live = false;
		};
	}, [results]);
	return (
		<div className="flex flex-col gap-3">
			<ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label="What was saved">
				{results.map((r) => (
					<li key={r.id} className="flex flex-col gap-1 text-sm">
						<span className="flex items-center gap-2 font-medium">
							{r.ok ? (
								<CircleCheck className="size-4 text-success" />
							) : (
								<CircleAlert className="size-4 text-destructive" />
							)}
							{r.label}
						</span>
						<span className="pl-6 text-muted-foreground">
							{r.ok ? <TestLine test={tests.get(r.id)} /> : r.problem}
						</span>
					</li>
				))}
			</ul>
			{results.some((r) => r.ok) && <StorageOffNote />}
			<div className={PAIR_ACTIONS}>
				<Button onClick={onClose}>Done</Button>
			</div>
		</div>
	);
}

function TestLine({ test }: { test: TestResult | undefined }) {
	if (!test) {
		return (
			<span className="inline-flex items-center gap-1">
				<Loader2 className="size-3 animate-spin" /> Testing…
			</span>
		);
	}
	return <>{test.ok ? test.detail : `Saved, but the test failed: ${test.detail}`}</>;
}

const peerOr = (peer: Peer, fallback: string) => peer?.name ?? fallback;

const ENDED: Record<
	Exclude<Extract<PairState, { step: "ended" }>["end"], "failed">,
	(other: string) => string
> = {
	expired: () => "Code expired",
	used: () => "This code was already used by another device. Show a new code there.",
	cancelled: () => "Cancelled. Nothing was sent.",
	"peer-cancelled": (other) => `${capitalize(other)} cancelled. Nothing was sent.`,
	"not-saved": (other) => `${capitalize(other)} did not save them.`,
	done: (other) => `Done. ${capitalize(other)} saved what you sent.`,
};

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function Ended({
	state,
	showing,
	peer,
	onNewCode,
	onClose,
}: {
	state: Extract<PairState, { step: "ended" }>;
	showing: boolean;
	peer: Peer;
	onNewCode: () => void;
	onClose: () => void;
}) {
	const text =
		state.end === "failed"
			? (state.detail ??
				"The devices could not connect safely. Nothing was sent. Start again with a new code.")
			: ENDED[state.end](peerOr(peer, "the other device"));
	return (
		<div className="flex flex-col gap-3">
			<p
				className={`m-0 text-center text-sm ${state.end === "done" ? "text-success" : ""}`}
				role="status"
				data-testid="pair-ended"
			>
				{text}
			</p>
			<div className={PAIR_ACTIONS}>
				{showing && state.end !== "done" ? (
					<Button onClick={onNewCode}>New code</Button>
				) : (
					<Button variant="outline" onClick={onClose}>
						Close
					</Button>
				)}
			</div>
		</div>
	);
}
