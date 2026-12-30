const encoder = new TextEncoder();

/** UTF-8 byte length of a string - matches what the ESP32 sees in book.txt. */
export function utf8ByteLength(s: string): number {
	return encoder.encode(s).length;
}

export function base64ToArrayBuffer(base64: string): ArrayBuffer {
	const binary = atob(base64);
	const buffer = new ArrayBuffer(binary.length);
	const bytes = new Uint8Array(buffer);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return buffer;
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	let binary = "";
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.length; i += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
	}
	return btoa(binary);
}

const XML_DECLARED_ENCODING = /^<\?xml[^>]*?\sencoding\s*=\s*["']([A-Za-z0-9._:-]{1,40})["']/;

/**
 * An XML file's text in the charset it declares (a byte-order mark first,
 * then `<?xml encoding="...">`), so an older Cyrillic FB2 in windows-1251 or
 * koi8-r reads as written. An unknown label falls back to UTF-8.
 */
export function decodeXml(bytes: Uint8Array): string {
	if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return decodeAs("utf-8", bytes);
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return decodeAs("utf-16le", bytes);
	if (bytes[0] === 0xfe && bytes[1] === 0xff) return decodeAs("utf-16be", bytes);
	const head = new TextDecoder("latin1").decode(bytes.subarray(0, 256)).trimStart();
	const declared = XML_DECLARED_ENCODING.exec(head)?.[1];
	return decodeAs(declared ?? "utf-8", bytes);
}

function decodeAs(label: string, bytes: Uint8Array): string {
	try {
		return new TextDecoder(label).decode(bytes);
	} catch {
		return new TextDecoder("utf-8").decode(bytes);
	}
}
