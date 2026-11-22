import { getPublicWebOrigins } from "./allowed-origins";

// The proxy ends TLS and may forward its own host, so the request URL the app
// sees can be http://internal-host while the browser's Origin is the public one.
export function isAllowedServerFnOrigin(origin: string, request: Request): boolean {
	return origin === new URL(request.url).origin || getPublicWebOrigins().includes(origin);
}
