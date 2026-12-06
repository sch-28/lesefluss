import { isS3PathStyle } from "./address";
import { normalizePrefix, type S3Config } from "./config";
import { canonicalQuery } from "./sigv4";

/** ListObjectsV2 for one key under the prefix: the cheapest request that proves reading works. */
export function s3ListUrl(config: S3Config): string {
	const endpoint = new URL(config.endpoint.trim());
	const query = canonicalQuery({
		"list-type": "2",
		"max-keys": "1",
		...(normalizePrefix(config.prefix) ? { prefix: normalizePrefix(config.prefix) } : {}),
	});
	return isS3PathStyle(config)
		? `${endpoint.protocol}//${endpoint.host}/${config.bucket}?${query}`
		: `${endpoint.protocol}//${config.bucket}.${endpoint.host}/?${query}`;
}
