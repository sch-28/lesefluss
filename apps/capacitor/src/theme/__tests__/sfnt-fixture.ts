/** A minimal sfnt with only a `name` table holding the given records. */
export function sfntWithNames(
	records: { platform: number; language: number; id: number; text: string }[],
) {
	const encoded = records.map((r) =>
		r.platform === 1
			? [...r.text].map((c) => c.charCodeAt(0))
			: [...r.text].flatMap((c) => [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 0xff]),
	);
	const header = 12 + 16;
	const nameHeader = 6 + records.length * 12;
	const total = header + nameHeader + encoded.reduce((n, e) => n + e.length, 0);
	const view = new DataView(new ArrayBuffer(total));
	view.setUint32(0, 0x00010000);
	view.setUint16(4, 1);
	view.setUint32(12, 0x6e616d65);
	view.setUint32(20, header);
	view.setUint32(24, total - header);
	view.setUint16(header + 2, records.length);
	view.setUint16(header + 4, nameHeader);
	let offset = 0;
	records.forEach((r, i) => {
		const at = header + 6 + i * 12;
		view.setUint16(at, r.platform);
		view.setUint16(at + 4, r.language);
		view.setUint16(at + 6, r.id);
		view.setUint16(at + 8, encoded[i].length);
		view.setUint16(at + 10, offset);
		for (const [k, byte] of encoded[i].entries())
			view.setUint8(header + nameHeader + offset + k, byte);
		offset += encoded[i].length;
	});
	return view.buffer;
}
