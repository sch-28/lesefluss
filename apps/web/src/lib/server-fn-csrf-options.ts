// Typed structurally: CsrfMiddlewareOptions defaults to the registered start
// instance, which start.ts builds from these options (a type cycle).
export const serverFnCsrfOptions = {
	filter: (ctx: { handlerType: string }) => ctx.handlerType === "serverFn",
	// Imported lazily: start.ts is bundled for the browser too, and the origin
	// list reads server env.
	origin: async (origin: string, ctx: { request: Request }) =>
		(await import("./server-fn-csrf")).isAllowedServerFnOrigin(origin, ctx.request),
};
