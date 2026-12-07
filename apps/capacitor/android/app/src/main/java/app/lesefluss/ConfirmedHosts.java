package app.lesefluss;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/** Plain-http hosts registered through confirmPlainHttp, for this process only; a request names one by grant, never by host. */
final class ConfirmedHosts {

    private final Map<String, String> hostById = new HashMap<>();
    private final Map<String, String> idByHost = new HashMap<>();
    synchronized String confirm(String address) {
        String host = CleartextGuard.confirmableHost(address);
        if (host == null) return null;
        String id = idByHost.get(host);
        if (id == null) {
            id = UUID.randomUUID().toString();
            idByHost.put(host, id);
            hostById.put(id, host);
        }
        return id;
    }

    synchronized String hostOf(String id) {
        return id == null ? null : hostById.get(id);
    }
}
