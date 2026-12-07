import {
	basicAuth,
	checkAddress,
	describeOpdsAnswer,
	OPDS_ACCEPT,
	plainHttpHostOf,
} from "@lesefluss/core/connectors";
import { type ConnectionRef, connectorRequest, describeHttpError } from "./connector-http";
import type { OpdsConfig, TestResult } from "./types";

export async function testOpds(
	config: OpdsConfig,
	connection: ConnectionRef = { draft: config },
): Promise<TestResult> {
	const address = checkAddress(config.catalogUrl);
	if (!address.ok) return { ok: false, part: "address", detail: address.reason };
	const headers: Record<string, string> = {
		accept: OPDS_ACCEPT,
	};
	if (config.username) headers.authorization = basicAuth(config.username, config.password);
	try {
		const res = await connectorRequest({
			url: address.url.href,
			method: "GET",
			headers,
			plainHttpHost: plainHttpHostOf(config),
			connection,
		});
		return describeOpdsAnswer(
			{ ...res, location: res.headers.location ?? null },
			config,
			address.url.href,
		);
	} catch (err) {
		return describeHttpError(err, address.url.host);
	}
}
