import { describe, expect, it } from "vitest";
import {
	AMBIENCE_LAYER_IDS,
	AMBIENCE_MAX_LAYERS,
	AMBIENCE_MIX_MAX_CHARS,
	ambienceLayers,
	DEFAULT_AMBIENCE_MIX,
	isAmbienceMixJson,
	parseAmbienceMix,
	serializeAmbienceMix,
	withAmbienceLayer,
} from "../ambience";

describe("parseAmbienceMix", () => {
	it.each([
		["never set", null],
		["missing", undefined],
		["empty", ""],
		["truncated", '{"master":0.5,"layers":{"ra'],
		["a list", "[1,2]"],
		["a bare null", "null"],
		["a number", "7"],
		["over the size cap", `{"master":1,"layers":{},"x":"${"a".repeat(AMBIENCE_MIX_MAX_CHARS)}"}`],
	])("falls back to the default when the value is %s", (_, json) => {
		expect(parseAmbienceMix(json)).toEqual(DEFAULT_AMBIENCE_MIX);
	});

	it("clamps volumes and drops the ones that are no number", () => {
		expect(
			parseAmbienceMix('{"master":7,"layers":{"rain":-1,"fire":2,"wind":"loud","birds":null}}'),
		).toEqual({ master: 1, layers: { rain: 0, fire: 1 } });
		expect(parseAmbienceMix('{"master":"x","layers":[0.5]}')).toEqual(DEFAULT_AMBIENCE_MIX);
	});

	it("keeps a newer version's layer through an edit here, and does not play it", () => {
		const stored = parseAmbienceMix('{"master":0.4,"layers":{"whales":0.3,"rain":0.6}}');
		expect(ambienceLayers(stored)).toEqual([{ id: "rain", volume: 0.6 }]);

		const saved = serializeAmbienceMix(withAmbienceLayer(stored, "fire", 0.2));
		expect(parseAmbienceMix(saved)).toEqual({
			master: 0.4,
			layers: { whales: 0.3, rain: 0.6, fire: 0.2 },
		});
	});

	it("takes ids named like object members as plain layers", () => {
		const mix = parseAmbienceMix('{"master":0.4,"layers":{"constructor":0.3,"__proto__":0.2}}');
		expect(ambienceLayers(mix)).toEqual([]);
		expect(serializeAmbienceMix(mix)).toBe('{"master":0.4,"layers":{"constructor":0.3}}');
	});
});

describe("a mix with only the piano (LESE-435.4)", () => {
	it("is a valid mix with something to play, wherever it is checked", () => {
		const mix = withAmbienceLayer(DEFAULT_AMBIENCE_MIX, "piano", 0.4);
		const json = serializeAmbienceMix(mix);
		expect(isAmbienceMixJson(json)).toBe(true);
		expect(parseAmbienceMix(json)).toEqual(mix);
		expect(ambienceLayers(mix)).toEqual([{ id: "piano", volume: 0.4 }]);
	});
});

describe("serializeAmbienceMix", () => {
	it("never writes a mix the server would refuse, and keeps the known layers first", () => {
		const unknown = Array.from({ length: 60 }, (_, i) => [
			`future-layer-with-a-long-name-${i}`.padEnd(32, "x"),
			1 / 3,
		]);
		const known = AMBIENCE_LAYER_IDS.map((id) => [id, 1 / 3]);
		const json = serializeAmbienceMix({
			master: 1 / 3,
			layers: Object.fromEntries([...unknown, ...known]),
		});
		expect(isAmbienceMixJson(json)).toBe(true);
		const mix = parseAmbienceMix(json);
		expect(Object.keys(mix.layers)).toHaveLength(AMBIENCE_MAX_LAYERS);
		expect(ambienceLayers(mix)).toHaveLength(AMBIENCE_LAYER_IDS.length);
	});

	it("takes a layer out", () => {
		const mix = withAmbienceLayer({ master: 1, layers: { rain: 1, fire: 1 } }, "rain", null);
		expect(serializeAmbienceMix(mix)).toBe('{"master":1,"layers":{"fire":1}}');
	});
});

describe("isAmbienceMixJson", () => {
	it("accepts layers it has never heard of", () => {
		expect(isAmbienceMixJson('{"master":0.5,"layers":{"whales":0.3}}')).toBe(true);
	});

	it.each([
		null,
		5,
		"",
		"{}",
		"[]",
		'{"master":0.5}',
		'{"layers":{}}',
		`{"master":0.5,"layers":{},"x":"${"a".repeat(AMBIENCE_MIX_MAX_CHARS)}"}`,
		JSON.stringify({
			master: 1,
			layers: Object.fromEntries(
				Array.from({ length: AMBIENCE_MAX_LAYERS + 1 }, (_, i) => [`l${i}`, 1]),
			),
		}),
	])("refuses %j", (value) => {
		expect(isAmbienceMixJson(value)).toBe(false);
	});
});
