import { createCsrfMiddleware, createStart } from "@tanstack/react-start";
import { serverFnCsrfOptions } from "./lib/server-fn-csrf-options";

const csrfMiddleware = createCsrfMiddleware(serverFnCsrfOptions);

export const startInstance = createStart(() => ({
	requestMiddleware: [csrfMiddleware],
}));
