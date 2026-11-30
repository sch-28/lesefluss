import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	forgetConnectionKeys,
	listConnections,
	removeConnection,
	saveConnection,
} from "../../connectors/connections";
import type { ConnectorConfig } from "../../connectors/types";
import { scheduleSyncPush } from "../../sync";
import { connectorKeys } from "./query-keys";

function useConnections() {
	return useQuery({ queryKey: connectorKeys.all, queryFn: listConnections });
}

function useSaveConnection() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (input: {
			config: ConnectorConfig;
			label: string;
			existingId?: string;
			remember?: boolean;
		}) => saveConnection(input),
		onSuccess: () => {
			scheduleSyncPush();
			return qc.invalidateQueries({ queryKey: connectorKeys.all });
		},
	});
}

function useRemoveConnection() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => removeConnection(id),
		onSuccess: () => {
			scheduleSyncPush();
			return qc.invalidateQueries({ queryKey: connectorKeys.all });
		},
	});
}

function useForgetConnectionKeys() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => forgetConnectionKeys(id),
		onSuccess: () => qc.invalidateQueries({ queryKey: connectorKeys.all }),
	});
}

export const connectorHooks = {
	useConnections,
	useSaveConnection,
	useRemoveConnection,
	useForgetConnectionKeys,
};
