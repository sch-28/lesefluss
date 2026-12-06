import { describe, expect, it } from "vitest";
import { sendQuestionText } from "./pair-send-question";

describe("the native send question", () => {
	it("names the bound recipient and which key each connection carries", () => {
		const text = sendQuestionText({
			checkWord: "crayon lizard",
			recipient: "mia",
			connections: [
				{ label: "Comics (s3.example.com)", access: "other-key", keyEnd: "YMIA" },
				{ label: "Kavita (kavita.example.com)", access: "own-key", keyEnd: null },
			],
		});
		expect(text).toEqual({
			message: "Send these 2 connections, keys included, to @mia?",
			detail:
				"Comics (s3.example.com) · a different key (ending …YMIA)\n" +
				"Kavita (kavita.example.com) · your own key\n\n" +
				"Only if @mia's screen shows: crayon lizard",
		});
	});

	it("keeps the question between devices of one account as it was", () => {
		expect(
			sendQuestionText({
				checkWord: "crayon lizard",
				recipient: null,
				connections: [{ label: "Books (s3.example.com)", access: "own-key", keyEnd: null }],
			}),
		).toEqual({
			message: "Send this connection, keys included, to the other device?",
			detail: "Books (s3.example.com)\n\nOnly if the other device shows: crayon lizard",
		});
	});
});
