import type { KeyObject } from "node:crypto";

export declare function publicKeyFromBase64(base64: string): KeyObject;
export declare function privateKeyFromBase64(base64: string): KeyObject;
export declare function signedMessage(version: string, digest: Buffer): Buffer;
export declare function fileDigest(file: string): Promise<Buffer>;
export declare function fileDigestSync(file: string): Buffer;
export declare function signDigest(version: string, digest: Buffer, privateKey: KeyObject): string;
export declare function isDigestSigned(
	version: string,
	digest: Buffer,
	signature: string,
	publicKey: KeyObject,
): boolean;
