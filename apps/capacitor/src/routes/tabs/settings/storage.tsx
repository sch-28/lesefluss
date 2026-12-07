import { createFileRoute } from "@tanstack/react-router";
import StorageSettings from "@/pages/settings/storage-settings";

export const Route = createFileRoute("/tabs/settings/storage")({
	component: StorageSettings,
});
