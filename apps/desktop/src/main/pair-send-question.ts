import type { PairSendLine, PairSendQuestion } from "../../../../packages/core/src/pairing";

function keyLine({ access, keyEnd }: PairSendLine): string {
	return access === "own-key" ? "your own key" : `a different key (ending …${keyEnd ?? ""})`;
}

/**
 * The dialog's text. The recipient is the handle the pairing's keys are bound
 * to: a peer holding another handle cannot finish the pairing, but the handle
 * itself is the one the page asked for.
 */
export function sendQuestionText({ checkWord, recipient, connections }: PairSendQuestion) {
	const what =
		connections.length === 1 ? "this connection" : `these ${connections.length} connections`;
	const lines = recipient
		? connections.map((line) => `${line.label} · ${keyLine(line)}`)
		: connections.map((line) => line.label);
	return {
		message: recipient
			? `Send ${what}, keys included, to @${recipient}?`
			: `Send ${what}, keys included, to the other device?`,
		detail: `${lines.join("\n")}\n\nOnly if ${recipient ? `@${recipient}'s screen` : "the other device"} shows: ${checkWord}`,
	};
}
