package app.lesefluss;

import android.util.Base64;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

import okhttp3.Call;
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
    private static final long MAX_ERROR_BODY_BYTES = 64L * 1024;
    private static final String DOWNLOAD_DIR = "connector-downloads";
    private static final long MAX_READ_BYTES = 64L * 1024 * 1024;

    private OkHttpClient client;
    private final ConfirmedHosts confirmedHosts = new ConfirmedHosts();
    private final Map<String, Call> downloads = new ConcurrentHashMap<>();
    /** A cancel can arrive before the worker thread has registered its call. */
    private final Set<String> cancelledBeforeStart = ConcurrentHashMap.newKeySet();

    @Override
    public void load() {
        client = new OkHttpClient.Builder()
                .followRedirects(false)
                .followSslRedirects(false)
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(30, TimeUnit.SECONDS)
                .build();
        // A download the app was killed during is never picked up again.
        File[] stale = downloadDir().listFiles();
        if (stale != null) for (File f : stale) f.delete();
    }

    private File downloadDir() {
        File dir = new File(getContext().getCacheDir(), DOWNLOAD_DIR);
        dir.mkdirs();
        return dir;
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

    /**
     * GET into a private cache file, refused past maxBytes: by Content-Length
     * before a byte is kept, and again while reading for a server that lies or
     * sends none. A non-2xx answer keeps no file, only a short body to read the
     * error from.
     */
    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url");
        String id = call.getString("id");
        // getLong is null for any number org.json parsed as an Integer, which every cap is.
        long maxBytes = call.getData().optLong("maxBytes", -1);
        String plainHttpHost = confirmedHosts.hostOf(call.getString("plainHttpGrant", null));
        if (!CleartextGuard.connectorMaySend(url, plainHttpHost) || id == null || maxBytes <= 0) {
            call.reject("Request refused", "REFUSED");
            return;
        }
        JSObject headers = call.getObject("headers", new JSObject());

        new Thread(() -> {
            File file = new File(downloadDir(), UUID.randomUUID().toString());
            try {
                Request.Builder req = new Request.Builder().url(url).get();
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String value = headers.optString(key, null);
                    if (value != null) req.header(key, value);
                }
                Call http = client.newCall(req.build());
                synchronized (downloads) {
                    downloads.put(id, http);
                    if (cancelledBeforeStart.remove(id)) http.cancel();
                }
                try (Response res = http.execute()) {
                    JSObject result = new JSObject();
                    result.put("status", res.code());
                    result.put("contentType", orNull(res.header("Content-Type")));
                    ResponseBody body = res.body();
                    if (!res.isSuccessful() || body == null) {
                        result.put("path", org.json.JSONObject.NULL);
                        result.put("body", body == null ? "" : readCapped(body, MAX_ERROR_BODY_BYTES));
                        call.resolve(result);
                        return;
                    }
                    long declared = body.contentLength();
                    if (declared > maxBytes) {
                        call.reject("Too large", "TOO_LARGE");
                        return;
                    }
                    long copied = 0;
                    long lastReport = 0;
                    byte[] buffer = new byte[64 * 1024];
                    try (InputStream in = body.byteStream(); FileOutputStream out = new FileOutputStream(file)) {
                        int n;
                        while ((n = in.read(buffer)) != -1) {
                            copied += n;
                            if (copied > maxBytes) throw new TooLarge();
                            out.write(buffer, 0, n);
                            if (copied - lastReport >= 512 * 1024) {
                                lastReport = copied;
                                JSObject progress = new JSObject();
                                progress.put("id", id);
                                progress.put("bytes", copied);
                                notifyListeners("downloadProgress", progress);
                            }
                        }
                    }
                    result.put("path", file.getAbsolutePath());
                    result.put("size", copied);
                    call.resolve(result);
                }
            } catch (TooLarge e) {
                file.delete();
                call.reject("Too large", "TOO_LARGE");
            } catch (Exception e) {
                file.delete();
                Call http = downloads.get(id);
                if (http != null && http.isCanceled()) {
                    call.reject("Cancelled", "CANCELLED");
                    return;
                }
                Log.w(TAG, "download from " + hostOf(url) + " failed: " + e.getClass().getSimpleName());
                call.reject("No answer", "NETWORK");
            } finally {
                downloads.remove(id);
                cancelledBeforeStart.remove(id);
            }
        }).start();
    }

    /**
     * GET some bytes into memory: a range when rangeStart and rangeEnd are set,
     * else the whole answer. Never keeps more than maxBytes and says whether the
     * answer held more. A ranged request answered with 200 is the whole file, so
     * none of it is read. The answer is checked in JS, which knows what it asked for.
     */
    @PluginMethod
    public void readBytes(PluginCall call) {
        String url = call.getString("url");
        long maxBytes = call.getData().optLong("maxBytes", -1);
        boolean ranged = call.getData().has("rangeStart") && !call.getData().isNull("rangeStart");
        long rangeStart = call.getData().optLong("rangeStart", -1);
        long rangeEnd = call.getData().optLong("rangeEnd", -1);
        String plainHttpHost = confirmedHosts.hostOf(call.getString("plainHttpGrant", null));
        if (!CleartextGuard.connectorMaySend(url, plainHttpHost)
                || maxBytes <= 0
                || maxBytes > MAX_READ_BYTES
                || (ranged && (rangeStart < 0 || rangeEnd < rangeStart || rangeEnd - rangeStart + 1 > maxBytes))) {
            call.reject("Request refused", "REFUSED");
            return;
        }
        JSObject headers = call.getObject("headers", new JSObject());

        new Thread(() -> {
            try {
                Request.Builder req = new Request.Builder().url(url).get();
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String value = headers.optString(key, null);
                    if (value != null) req.header(key, value);
                }
                if (ranged) {
                    req.header("Range", "bytes=" + rangeStart + "-" + rangeEnd);
                    // A compressed answer would be a range of the compressed bytes, not of the file.
                    req.header("Accept-Encoding", "identity");
                }
                try (Response res = client.newCall(req.build()).execute()) {
                    JSObject result = new JSObject();
                    result.put("status", res.code());
                    result.put("contentRange", orNull(res.header("Content-Range")));
                    ResponseBody body = res.body();
                    if (!res.isSuccessful() || body == null) {
                        result.put("body", body == null ? "" : readCapped(body, MAX_ERROR_BODY_BYTES));
                        call.resolve(result);
                        return;
                    }
                    if (ranged && res.code() == 200) {
                        call.resolve(result);
                        return;
                    }
                    BufferedSource source = body.source();
                    source.request(maxBytes + 1);
                    long held = source.getBuffer().size();
                    byte[] data = source.getBuffer().readByteArray(Math.min(held, maxBytes));
                    result.put("data", Base64.encodeToString(data, Base64.NO_WRAP));
                    result.put("overflow", held > maxBytes);
                    call.resolve(result);
                }
            } catch (Exception e) {
                Log.w(TAG, "read from " + hostOf(url) + " failed: " + e.getClass().getSimpleName());
                call.reject("No answer", "NETWORK");
            }
        }).start();
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        String id = call.getString("id", "");
        synchronized (downloads) {
            Call http = downloads.get(id);
            if (http != null) http.cancel();
            else cancelledBeforeStart.add(id);
        }
        call.resolve();
    }

    /** Deletes a downloaded file; only ever one in the download directory. */
    @PluginMethod
    public void discard(PluginCall call) {
        String path = call.getString("path");
        try {
            File dir = downloadDir().getCanonicalFile();
            File file = path == null ? null : new File(path).getCanonicalFile();
            if (file == null || !dir.equals(file.getParentFile())) {
                call.reject("Not a download", "REFUSED");
                return;
            }
            file.delete();
            call.resolve();
        } catch (IOException e) {
            call.reject("Not a download", "REFUSED");
        }
    }

    private static final class TooLarge extends IOException {}

    private static String readCapped(ResponseBody body) throws IOException {
        return readCapped(body, MAX_BODY_BYTES);
    }

    private static String readCapped(ResponseBody body, long max) throws IOException {
        if (body == null) return "";
        BufferedSource source = body.source();
        source.request(max + 1);
        long size = Math.min(source.getBuffer().size(), max);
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
