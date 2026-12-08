import type { SocialIdentity } from "@lesefluss/core";
import {
	formatPairCode,
	newPairSecret,
	type PairBinding,
	type PairCode,
	type PairCredentials,
	type PairOpened,
	type PairScope,
	type PairSendItem,
	pairLink,
	pairOwnKeyRefused,
} from "@lesefluss/core/pairing";
import type { DesktopPairing } from "../desktop";
import { serverNow } from "../sync/server-clock";
import { PairServerError, type PairServerItem, type PairTransport } from "./transport";

export type PairEnd =
	| "expired"
	| "used"
	| "cancelled"
	| "peer-cancelled"
	| "not-saved"
	| "failed"
	| "done";

export type PairReceivedConnections = Extract<PairOpened, { kind: "connections" }>;

/** The other account as the relay names it; null between devices of one account. */
export type PairPeer = SocialIdentity | null;

export type PairState =
	| { step: "starting" }
	| { step: "showing"; link: string; typed: string; expiresAt: number }
	/** A code from another account: who shares, before this device answers. */
	| { step: "confirm-sender"; peer: SocialIdentity }
	| { step: "check"; checkWord: string; peer: PairPeer }
	| { step: "waiting-peer"; checkWord: string; peer: PairPeer }
	| { step: "paired"; checkWord: string; peer: PairPeer }
	| { step: "sent" }
	| { step: "received"; handle: string; connections: PairReceivedConnections; peer: PairPeer }
	| { step: "ended"; end: PairEnd; detail?: string };

const RETRY_MS = 2_000;
const SEND_REFUSED = "This device refused to send. Nothing was sent. Start again with a new code.";
const MAX_POLL_FAILURES = 3;
// The server forgets live sessions on a restart, long before the code would expire.
const SESSION_LOST = "The connection to the other device was lost. Start again with a new code.";
const NOT_YOU = "The server named another account than yours. Nothing was shared.";

type Deps = {
	engine: DesktopPairing;
	transport: PairTransport;
	/** Where the shown link points; lesefluss.app when not given. */
	linkOrigin?: string;
	/**
	 * The signed-in account's id, to check the relay names this account as the
	 * one in an account pairing; without it an account pairing fails.
	 */
	ownUserId?: () => Promise<string>;
	now?: () => number;
	wait?: (ms: number) => Promise<void>;
};

/**
 * One pairing from either side. Nothing is sealed until both users said the
 * check word matches; leaving at any point cancels it on both devices.
 */
export class PairSession {
	private state: PairState = { step: "starting" };
	private readonly listeners = new Set<() => void>();
	private readonly abort = new AbortController();
	private readonly now: () => number;
	private readonly wait: (ms: number) => Promise<void>;
	private handle: string | null = null;
	private code: PairCode | null = null;
	private sid: string | null = null;
	private token: string | null = null;
	private expiresAt: number | null = null;
	private role: "initiator" | "responder" = "initiator";
	private scope: PairScope = "self";
	private consumed = 0;
	private checkWord = "";
	private confirmedThere = false;
	/** Handshake steps taken: the answer or the revealed key, then the peer's proof. */
	private handshake = 0;
	private confirming = false;
	private peer: PairPeer = null;
	/** The account code this device opened, kept until the user says the sender is right. */
	private opened: { commitment: string; binding: PairBinding } | null = null;

	constructor(private readonly deps: Deps) {
		// The code expires on the server's clock.
		this.now = deps.now ?? serverNow;
		this.wait =
			deps.wait ??
			((ms) =>
				new Promise((resolve) => {
					setTimeout(resolve, ms);
				}));
	}

	get current(): PairState {
		return this.state;
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	private set(state: PairState) {
		if (this.state.step === "ended") return;
		this.state = state;
		for (const listener of this.listeners) listener();
	}

	private get ended() {
		return this.state.step === "ended";
	}

	/** Shows a code for the other device; `account` for a friend's account, which only receives. */
	async show(scope: PairScope = "self"): Promise<void> {
		this.role = "initiator";
		this.scope = scope;
		try {
			const { handle, commitment } = await this.deps.engine.createInitiator({ scope });
			this.handle = handle;
			if (await this.closedMeanwhile()) return;
			const created = await this.deps.transport.create(commitment, scope);
			this.sid = created.sid;
			this.token = created.token;
			this.expiresAt = created.expiresAt;
			if (await this.closedMeanwhile()) return;
			this.code = { sid: created.sid, secret: newPairSecret() };
			this.set({
				step: "showing",
				link: pairLink(this.code, this.deps.linkOrigin),
				typed: formatPairCode(this.code),
				expiresAt: created.expiresAt,
			});
			void this.poll();
		} catch (err) {
			await this.fail(err);
		}
	}

	/**
	 * Answers a code the other device shows. A code from another account stops
	 * at `confirm-sender` until the user answers `acceptSender`.
	 */
	async join(code: PairCode): Promise<void> {
		this.role = "responder";
		this.code = code;
		try {
			const opened = await this.deps.transport.open(code.sid);
			this.expiresAt = opened.expiresAt;
			if (this.ended) return;
			if (opened.scope !== "account") return await this.answer(code, opened.commitment);
			const { peer, you } = opened;
			if (!peer || !you) return await this.finish("failed");
			if (!(await this.isMe(you))) return await this.finish("failed", NOT_YOU);
			if (this.ended) return;
			this.peer = peer;
			this.opened = {
				commitment: opened.commitment,
				binding: {
					scope: "account",
					initiator: { userId: peer.userId, handle: peer.handle },
					responder: { userId: you.userId, handle: you.handle },
				},
			};
			this.set({ step: "confirm-sender", peer });
		} catch (err) {
			await this.fail(err);
		}
	}

	/** The user's answer to "<name> wants to share storage with you". */
	async acceptSender(yes: boolean): Promise<void> {
		const opened = this.opened;
		const code = this.code;
		if (this.state.step !== "confirm-sender" || !opened || !code) return;
		this.opened = null;
		if (!yes) return this.cancel();
		try {
			await this.answer(code, opened.commitment, opened.binding);
		} catch (err) {
			await this.fail(err);
		}
	}

	private async answer(code: PairCode, commitment: string, binding?: PairBinding) {
		this.set({ step: "starting" });
		const responder = await this.deps.engine.createResponder({ code, commitment, binding });
		this.handle = responder.handle;
		if (await this.closedMeanwhile()) return;
		const answered = await this.deps.transport.answer(code.sid, responder.key);
		this.sid = code.sid;
		this.token = answered.token;
		if (await this.closedMeanwhile()) return;
		void this.poll();
	}

	private async isMe(you: SocialIdentity): Promise<boolean> {
		if (!this.deps.ownUserId) return false;
		return (await this.deps.ownUserId()) === you.userId;
	}

	/** The showing side's clock: the server ends the session at the same moment. */
	expireIfDue(): void {
		if (this.state.step === "showing" && this.now() >= this.state.expiresAt) {
			void this.finish("expired");
		}
	}

	/** The user's answer to "the other device shows <word>". */
	async confirm(matches: boolean): Promise<void> {
		if (this.state.step !== "check" || !this.handle || this.confirming) return;
		this.confirming = true;
		if (!matches) {
			await this.cancel();
			return;
		}
		try {
			const blob = await this.deps.engine.sealConfirm(this.handle);
			await this.post(blob);
			this.set(
				this.confirmedThere
					? { step: "paired", checkWord: this.checkWord, peer: this.peer }
					: { step: "waiting-peer", checkWord: this.checkWord, peer: this.peer },
			);
		} catch (err) {
			await this.fail(err);
		}
	}

	/**
	 * Returns false when the user said no in the desktop's own confirmation.
	 * `credentials`: a different key per connection id, only to another account.
	 * Throws only an own-key refusal, after which the pairing stays open; any other refusal ends it.
	 */
	async send(
		items: PairSendItem[],
		device: string,
		credentials?: Record<string, PairCredentials>,
	): Promise<boolean> {
		if (this.state.step !== "paired" || !this.handle) return false;
		let blob: string | null;
		try {
			blob = await this.deps.engine.sealConnections(this.handle, {
				items,
				device,
				...(credentials ? { credentials } : {}),
			});
		} catch (err) {
			if (pairOwnKeyRefused(err)) throw err;
			// The engine dropped the pairing; end it here too so the other side stops waiting.
			await this.finish("failed", SEND_REFUSED);
			return true;
		}
		if (blob === null) return false;
		try {
			await this.post(blob);
			this.set({ step: "sent" });
			return true;
		} catch (err) {
			await this.fail(err);
			return true;
		}
	}

	/** After the received connections are saved: ends the session on both devices. */
	async done(): Promise<void> {
		await this.finish("done");
	}

	async cancel(): Promise<void> {
		await this.finish("cancelled");
	}

	/** Left while the server call ran: the session it opened is closed at once, not left to expire. */
	private async closedMeanwhile(): Promise<boolean> {
		if (!this.ended) return false;
		if (this.handle) await this.deps.engine.close(this.handle).catch(() => {});
		if (this.sid && this.token) {
			await this.deps.transport.close(this.sid, this.token, "cancelled").catch(() => {});
		}
		return true;
	}

	private async post(blob: string) {
		if (!this.sid || !this.token) throw new Error("not connected");
		await this.deps.transport.send(this.sid, this.token, blob);
	}

	private async finish(end: Exclude<PairEnd, "peer-cancelled" | "not-saved">, detail?: string) {
		if (this.ended) return;
		const { sid, token, handle, code } = this;
		const declining = this.state.step === "confirm-sender" && code;
		this.set({ step: "ended", end, detail });
		this.abort.abort();
		if (handle) await this.deps.engine.close(handle).catch(() => {});
		if (sid && token && (end === "cancelled" || end === "done" || end === "failed")) {
			await this.deps.transport.close(sid, token, end).catch(() => {});
		}
		// No token before the answer: the sharer would wait for the code to expire.
		if (declining) await this.deps.transport.decline(declining.sid).catch(() => {});
	}

	private async fail(err: unknown) {
		if (this.ended) return;
		if (err instanceof PairServerError) {
			if (err.problem === "gone") {
				const isLost = this.expiresAt !== null && this.now() < this.expiresAt;
				return isLost ? this.finish("failed", SESSION_LOST) : this.finish("expired");
			}
			if (err.problem === "answered") return this.finish("used");
			if (err.problem === "limit") {
				return this.finish("failed", "Too many tries. Wait a few minutes, then start again.");
			}
			if (err.problem === "update") {
				return this.finish("failed", "This code needs a newer Lesefluss on this device.");
			}
			return this.finish("failed", "No connection to Lesefluss. Check the network and try again.");
		}
		return this.finish("failed");
	}

	private async poll() {
		let failures = 0;
		while (!this.ended && this.sid && this.token) {
			try {
				const answer = await this.deps.transport.receive(
					this.sid,
					this.token,
					this.consumed,
					this.abort.signal,
				);
				failures = 0;
				if (this.ended) return;
				if (answer.state === "closed") {
					this.peerClosed(answer.reason, answer.byPeer);
					return;
				}
				for (const item of answer.items) {
					this.consumed++;
					await this.take(item);
					if (this.ended) return;
				}
			} catch (err) {
				if (this.ended) return;
				if (err instanceof PairServerError && err.problem !== "network") return this.fail(err);
				if (++failures >= MAX_POLL_FAILURES) return this.fail(err);
				await this.wait(RETRY_MS);
			}
		}
	}

	private peerClosed(reason: "done" | "cancelled" | "failed" | "expired", byPeer: boolean) {
		const end: PairEnd =
			reason === "cancelled" && byPeer
				? this.state.step === "sent"
					? "not-saved"
					: "peer-cancelled"
				: reason === "cancelled"
					? "cancelled"
					: reason;
		const { handle } = this;
		this.set({ step: "ended", end });
		this.abort.abort();
		if (handle) void this.deps.engine.close(handle).catch(() => {});
	}

	private async proveToInitiator(handle: string, initiatorKey: string) {
		const { proof, checkWord } = await this.deps.engine.acceptReveal(handle, initiatorKey);
		this.checkWord = checkWord;
		await this.post(proof);
	}

	private async checkInitiatorProof(handle: string, proof: string) {
		if (!(await this.deps.engine.verifyInitiator(handle, proof))) return this.finish("failed");
		this.set({ step: "check", checkWord: this.checkWord, peer: this.peer });
	}

	private async acceptResponderProof(handle: string, proof: string) {
		const accepted = await this.deps.engine.acceptProof(handle, proof);
		if (!accepted.ok) return this.finish("failed");
		this.checkWord = accepted.checkWord;
		await this.post(accepted.proof);
		this.set({ step: "check", checkWord: accepted.checkWord, peer: this.peer });
	}

	/**
	 * An account code's answer names who joined; the binding goes into the keys,
	 * so a relay that lies about either account fails the check word. False
	 * when an account code's answer names nobody.
	 */
	private async bindingOf(
		item: Extract<PairServerItem, { kind: "answer" }>,
	): Promise<PairBinding | undefined | false> {
		if (this.scope !== "account") return undefined;
		if (!item.peer || !item.you || !(await this.isMe(item.you))) return false;
		this.peer = item.peer;
		return {
			scope: "account",
			initiator: { userId: item.you.userId, handle: item.you.handle },
			responder: { userId: item.peer.userId, handle: item.peer.handle },
		};
	}

	private async take(item: PairServerItem) {
		const { handle } = this;
		if (!handle) return;
		try {
			if (item.kind === "answer") {
				if (this.role !== "initiator" || !this.code || this.handshake > 0) {
					return this.finish("failed");
				}
				this.handshake = 1;
				if (this.scope === "account" && (!item.peer || !item.you)) return this.finish("failed");
				const binding = await this.bindingOf(item);
				if (binding === false) return this.finish("failed", NOT_YOU);
				if (this.ended) return;
				await this.post(
					await this.deps.engine.revealKey(handle, { code: this.code, key: item.key, binding }),
				);
				return;
			}
			if (this.role === "responder" && this.handshake < 2) {
				this.handshake++;
				if (this.handshake === 1) await this.proveToInitiator(handle, item.blob);
				else await this.checkInitiatorProof(handle, item.blob);
				return;
			}
			if (this.role === "initiator" && this.handshake === 1) {
				this.handshake = 2;
				await this.acceptResponderProof(handle, item.blob);
				return;
			}
			const opened = await this.deps.engine.open(handle, item.blob);
			if (opened.kind === "confirm") {
				this.confirmedThere = true;
				if (this.state.step === "waiting-peer") {
					this.set({ step: "paired", checkWord: this.checkWord, peer: this.peer });
				}
				return;
			}
			this.set({ step: "received", handle, connections: opened, peer: this.peer });
		} catch (err) {
			await this.fail(err);
		}
	}
}
