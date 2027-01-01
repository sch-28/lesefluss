import { describe, expect, it } from "vitest";
import { NameTally, suggestionsFrom } from "../name-suggestions";

/** A book whose "words" are its characters, so a position can be written as an offset. */
const bookOf = (text: string) => ({ text, charOf: (word: number) => Math.min(word, text.length) });
const read = (text: string, to = text.length) => {
	const tally = new NameTally(bookOf(text));
	tally.readTo(to);
	return tally;
};
const labels = (text: string) =>
	read(text)
		.names()
		.map((name) => name.label);

describe("names read so far", () => {
	it("finds a name written three times inside sentences, not words that only start one", () => {
		const text = `Then the door opened and Darrow came in. ${"However, we waited for Darrow there. ".repeat(3)}`;
		expect(labels(text)).toEqual(["Darrow"]);
	});

	it("wants three mentions", () => {
		expect(labels("We met Darrow here. We met Darrow there. Nobody else came along.")).toEqual([]);
	});

	it("leaves out a word the book mostly writes small, days, titles, God and I'm", () => {
		const text =
			"I hope Will and will and will, on Monday, and God, and I'm, and I’m, sir. ".repeat(4);
		expect(labels(text)).toEqual([]);
	});

	it("skips headings and words in capitals", () => {
		const text = `${"# The Hall of Mustang\n\nwe saw the HOWLERS run away.\n\n".repeat(5)}`;
		expect(labels(text)).toEqual([]);
	});

	it("counts a possessive as the name", () => {
		expect(
			read("we took Darrow's knife, Darrow’s ship and then Darrow. ".repeat(1)).names(),
		).toEqual([{ label: "Darrow", fullName: null, mentions: 3 }]);
	});

	it("suggests the word that stands alone, with the full name beside it", () => {
		const text = `${"then Elizabeth Bennet came by. ".repeat(3)}${"so Elizabeth sat down. ".repeat(6)}`;
		expect(read(text).names()[0]).toEqual({
			label: "Elizabeth",
			fullName: "Elizabeth Bennet",
			mentions: 9,
		});
	});

	it("takes no sentence start into a full name", () => {
		const text = `${"But Victra laughed. ".repeat(3)}${"and so Victra went. ".repeat(3)}`;
		expect(read(text).names()).toEqual([{ label: "Victra", fullName: null, mentions: 6 }]);
	});

	it("lists one person once, by the name that stands alone", () => {
		const text = `${"we saw Harry Potter there. ".repeat(4)}${"and Harry sat down. ".repeat(12)}`;
		expect(labels(text)).toEqual(["Harry"]);
	});

	it("keeps a name of two words that never stand alone whole", () => {
		expect(labels("we sailed for New Haven that night. ".repeat(4))).toEqual(["New Haven"]);
	});

	it("does not end a sentence after a title, and puts people first", () => {
		const text = `${"we walked through Meryton again. ".repeat(6)}${"she thanked Mr. Darcy twice. ".repeat(3)}`;
		expect(labels(text)).toEqual(["Darcy", "Meryton"]);
	});

	it("in German wants a sign of a person, and folds the genitive", () => {
		const text =
			"Am Abend sah Anna den Hund im Garten, und der Mann trug die Lampe ins Haus, sagte Anna. Dann nahm sie Annas Mantel vom Haken. ".repeat(
				4,
			);
		expect(read(text).names()).toEqual([{ label: "Anna", fullName: null, mentions: 12 }]);
	});

	it("finds nothing in a script without capitals", () => {
		expect(labels("昨日、太郎は駅へ行った。太郎は笑った。".repeat(5))).toEqual([]);
	});
});

describe("spoilers", () => {
	const early = "we met Darrow on the way home. ".repeat(4);
	const text = `${early}\n\n${"then Sevro died beside Sevro, for Sevro. ".repeat(4)}`;

	it("never reads past the word it is given", () => {
		for (let to = 0; to <= early.length + 2; to += 7)
			expect(
				read(text, to)
					.names()
					.map((n) => n.label),
			).not.toContain("Sevro");
		expect(
			read(text)
				.names()
				.map((n) => n.label),
		).toContain("Sevro");
	});

	it("forgets what lies ahead after the position moves back", () => {
		const tally = read(text);
		tally.readTo(early.length);
		expect(tally.names().map((n) => n.label)).toEqual(["Darrow"]);
	});

	it("counts the same read at once or word by word", () => {
		const whole = read(text).names();
		const tally = new NameTally(bookOf(text));
		for (const match of text.matchAll(/\S+\s*/g)) tally.readTo(match.index);
		tally.readTo(text.length);
		expect(tally.names()).toEqual(whole);
		const stepped = new NameTally(bookOf(text));
		while (!stepped.readTo(text.length, 10)) {}
		expect(stepped.names()).toEqual(whole);
	});
});

describe("what is offered", () => {
	const name = (label: string) => ({ label, fullName: null, mentions: 3 });
	const names = ["Ana", "Ben", "Cleo", "Dan", "Eva", "Finn", "Gus"].map(name);
	const offered = (over: Partial<Parameters<typeof suggestionsFrom>[1]>) =>
		suggestionsFrom(names, { scene: "", labels: [], dismissed: [], ...over }).map((n) => n.label);

	it("is at most five, those in the scene first", () => {
		expect(offered({ scene: "Gus waved." })).toEqual(["Gus", "Ana", "Ben", "Cleo", "Dan"]);
	});

	it("keeps a person dismissed when the book goes on to use another form of the name", () => {
		const harry = { label: "Harry", fullName: "Harry Potter", mentions: 16 };
		const from = (dismissed: string[], known = harry) =>
			suggestionsFrom([known], { scene: "", labels: [], dismissed });
		expect(from(["harry potter"])).toEqual([]);
		expect(from(["harry"], { ...harry, label: "Harry Potter" })).toEqual([]);
		expect(from(["harry"])).toEqual([]);
		expect(from(["james potter"])).toEqual([harry]);
	});

	it("leaves out dismissed names and any an entry's label already holds", () => {
		expect(offered({ labels: ["Ben au Arcos"], dismissed: ["ana"] })).toEqual([
			"Cleo",
			"Dan",
			"Eva",
			"Finn",
			"Gus",
		]);
	});
});
