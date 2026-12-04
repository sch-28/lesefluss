import { createFileRoute } from "@tanstack/react-router";

// Liveness only: a database outage must not make the orchestrator restart a healthy server.
export const Route = createFileRoute("/api/health")({
	server: {
		handlers: {
			GET: () =>
				new Response('{"status":"ok"}', {
					headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
				}),
		},
	},
});
