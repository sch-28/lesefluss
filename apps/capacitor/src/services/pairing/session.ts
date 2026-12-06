import {
	formatPairCode,
	newPairSecret,
	type PairCode,
	type PairOpened,
	type PairSendItem,
	pairLink,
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

export type PairState =
	| { step: "starting" }
	| { step: "showing"; link: string; typed: string; expiresAt: number }
	| { step: "check"; checkWord: string }
	| { step: "waiting-peer"; checkWord: string }
	| { step: "paired"; checkWord: string }
	| { step: "sent" }
	| { step: "received"; handle: string; connections: PairReceivedConnections }
	| { step: "ended"; end: PairEnd; detail?: string };

const RETRY_MS = 2_000;
const MAX_POLL_FAILURES = 3;

type Deps = {
	engine: DesktopPairing;
	transport: PairTransport;
	/** Where the shown link points; lesefluss.app when not given. */
	linkOrigin?: string;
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
	private role: "initiator" | "responder" = "initiator";
	private consumed = 0;
	private checkWord = "";
	private confirmedThere = false;
	/** Handshake steps taken: the answer or the revealed key, then the peer's proof. */
	private handshake = 0;
	private confirming = false;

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

	/** Shows a code for the other device. */
	async show(): Promise<void> {
		this.role = "initiator";
		try {
			const { handle, commitment } = await this.deps.engine.createInitiator();
			this.handle = handle;
			if (await this.closedMeanwhile()) return;
			const created = await this.deps.transport.create(commitment);
			this.sid = created.sid;
			this.token = created.token;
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

	/** Answers a code the other device shows. */
	async join(code: PairCode): Promise<void> {
		this.role = "responder";
		this.code = code;
		try {
			const opened = await this.deps.transport.open(code.sid);
			const responder = await this.deps.engine.createResponder({
				code,
				commitment: opened.commitment,
			});
			this.handle = responder.handle;
			if (await this.closedMeanwhile()) return;
			const answered = await this.deps.transport.answer(code.sid, responder.key);
			this.sid = code.sid;
			this.token = answered.token;
			if (await this.closedMeanwhile()) return;
			void this.poll();
		} catch (err) {
			await this.fail(err);
		}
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
					? { step: "paired", checkWord: this.checkWord }
					: { step: "waiting-peer", checkWord: this.checkWord },
			);
		} catch (err) {
			await this.fail(err);
		}
	}

	/** Returns false when the user said no in the desktop's own confirmation. */
	async send(items: PairSendItem[], device: string): Promise<boolean> {
		if (this.state.step !== "paired" || !this.handle) return false;
		const blob = await this.deps.engine.sealConnections(this.handle, { items, device });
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
		const { sid, token, handle } = this;
		this.set({ step: "ended", end, detail });
		this.abort.abort();
		if (handle) await this.deps.engine.close(handle).catch(() => {});
		if (sid && token && (end === "cancelled" || end === "done" || end === "failed")) {
			await this.deps.transport.close(sid, token, end).catch(() => {});
		}
	}

	private async fail(err: unknown) {
		if (this.ended) return;
		if (err instanceof PairServerError) {
			if (err.problem === "gone") return this.finish("expired");
			if (err.problem === "answered") return this.finish("used");
			if (err.problem === "limit") {
				return this.finish("failed", "Too many tries. Wait a few minutes, then start again.");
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
		this.set({ step: "check", checkWord: this.checkWord });
	}

	private async acceptResponderProof(handle: string, proof: string) {
		const accepted = await this.deps.engine.acceptProof(handle, proof);
		if (!accepted.ok) return this.finish("failed");
		this.checkWord = accepted.checkWord;
		await this.post(accepted.proof);
		this.set({ step: "check", checkWord: accepted.checkWord });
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
				await this.post(
					await this.deps.engine.revealKey(handle, { code: this.code, key: item.key }),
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
					this.set({ step: "paired", checkWord: this.checkWord });
				}
				return;
			}
			this.set({ step: "received", handle, connections: opened });
		} catch (err) {
			await this.fail(err);
		}
	}
}
