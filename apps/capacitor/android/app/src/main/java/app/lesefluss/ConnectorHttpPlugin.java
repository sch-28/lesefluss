package app.lesefluss;

import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;
import okio.BufferedSource;

/**
 * Requests to a user's own storage (S3, OPDS). Read-only by construction: GET
 * and HEAD only, no cookies, no redirects (a redirect could carry the
 * credentials to another host or onto plain http). Logs the host, never the URL.
 */
@CapacitorPlugin(name = "ConnectorHttp")
public class ConnectorHttpPlugin extends Plugin {

    private static final String TAG = "ConnectorHttp";
    private static final long MAX_BODY_BYTES = 2L * 1024 * 1024;

    private OkHttpClient client;
    private final ConfirmedHosts confirmedHosts = new ConfirmedHosts();

    @Override
    public void load() {
        client = new OkHttpClient.Builder()
                .followRedirects(false)
                .followSslRedirects(false)
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(30, TimeUnit.SECONDS)
                .build();
    }

    /** Registers the host of a plain-http address and returns the grant a request to it must carry. */
    @PluginMethod
    public void confirmPlainHttp(PluginCall call) {
        String id = confirmedHosts.confirm(call.getString("address"));
        if (id == null) {
            call.reject("Not a plain-http address", "REFUSED");
            return;
        }
        JSObject result = new JSObject();
        result.put("plainHttpGrant", id);
        call.resolve(result);
    }

    @PluginMethod
    public void request(PluginCall call) {
        String url = call.getString("url");
        String method = call.getString("method", "GET");
        String plainHttpHost = confirmedHosts.hostOf(call.getString("plainHttpGrant", null));
        if (!CleartextGuard.connectorMaySend(url, plainHttpHost)
                || !("GET".equals(method) || "HEAD".equals(method))) {
            call.reject("Request refused", "REFUSED");
            return;
        }
        JSObject headers = call.getObject("headers", new JSObject());

        new Thread(() -> {
            try {
                Request.Builder req = new Request.Builder().url(url).method(method, null);
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String value = headers.optString(key, null);
                    if (value != null) req.header(key, value);
                }
                try (Response res = client.newCall(req.build()).execute()) {
                    JSObject result = new JSObject();
                    result.put("status", res.code());
                    ResponseBody body = res.body();
                    String text = readCapped(body);
                    result.put("body", text);
                    result.put("truncated", body != null && body.source().getBuffer().size() > 0);
                    JSObject answerHeaders = new JSObject();
                    answerHeaders.put("contentType", orNull(res.header("Content-Type")));
                    answerHeaders.put("contentLength", orNull(res.header("Content-Length")));
                    answerHeaders.put("location", orNull(res.header("Location")));
                    result.put("headers", answerHeaders);
                    call.resolve(result);
                }
            } catch (Exception e) {
                Log.w(TAG, "request to " + hostOf(url) + " failed: " + e.getClass().getSimpleName());
                call.reject("No answer", "NETWORK");
            }
        }).start();
    }

    private static String readCapped(ResponseBody body) throws IOException {
        if (body == null) return "";
        BufferedSource source = body.source();
        source.request(MAX_BODY_BYTES + 1);
        long size = Math.min(source.getBuffer().size(), MAX_BODY_BYTES);
        return source.getBuffer().readString(size, StandardCharsets.UTF_8);
    }

    // JSONObject.put drops a key whose value is null; the JS side expects null.
    private static Object orNull(String value) {
        return value == null ? org.json.JSONObject.NULL : value;
    }

    private static String hostOf(String url) {
        try {
            String host = new URI(url).getHost();
            return host == null ? "?" : host;
        } catch (Exception e) {
            return "?";
        }
    }
}
