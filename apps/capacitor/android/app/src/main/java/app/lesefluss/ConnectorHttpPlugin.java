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
import java.io.RandomAccessFile;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

import okhttp3.Call;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;
import okio.BufferedSink;
import okio.BufferedSource;

/**
 * Requests to a user's own storage (S3, OPDS). Reads are GET and HEAD only;
 * write() alone sends the S3 store and remove ops ConnectorWriteGuard allows.
 * No cookies, no redirects (a redirect could carry the
 * credentials to another host or onto plain http). Logs the host, never the URL.
 */
@CapacitorPlugin(name = "ConnectorHttp")
public class ConnectorHttpPlugin extends Plugin {

    private static final String TAG = "ConnectorHttp";
    private static final long MAX_BODY_BYTES = 2L * 1024 * 1024;
    private static final long MAX_ERROR_BODY_BYTES = 64L * 1024;
    private static final String DOWNLOAD_DIR = "connector-downloads";
    private static final long MAX_READ_BYTES = 64L * 1024 * 1024;
    /** At least FINGERPRINT_MAX_BYTES in remote-file.ts, the largest file the app fingerprints. */
    private static final long MAX_HASH_BYTES = 2L * 1024 * 1024 * 1024;


    private OkHttpClient client;
    private final ConfirmedHosts confirmedHosts = new ConfirmedHosts();
    private final Map<String, Call> downloads = new ConcurrentHashMap<>();
    /** A cancel can arrive before the worker thread has registered its call. */
    private final Set<String> cancelledBeforeStart = ConcurrentHashMap.newKeySet();
    private final Map<String, Call> hashes = new ConcurrentHashMap<>();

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

    /**
     * SHA-256 of a whole file of `total` bytes, streamed through one GET of
     * bytes 0 to total-1 on a background thread: no file bytes cross the bridge
     * (LESE-425). Answers like readBytes: a non-2xx with the start of its body,
     * a 200 with nothing read (the server ignored the range); else the
     * Content-Range, how many bytes came and whether more did, checked in JS.
     */
    @PluginMethod
    public void hashFile(PluginCall call) {
        String url = call.getString("url");
        String id = call.getString("id");
        long total = call.getData().optLong("total", -1);
        boolean progress = call.getData().optBoolean("progress", false);
        String plainHttpHost = confirmedHosts.hostOf(call.getString("plainHttpGrant", null));
        if (!CleartextGuard.connectorMaySend(url, plainHttpHost)
                || id == null
                || total <= 0
                || total > MAX_HASH_BYTES) {
            call.reject("Request refused", "REFUSED");
            return;
        }
        JSObject headers = call.getObject("headers", new JSObject());

        new Thread(() -> {
            android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);
            try {
                Request.Builder req = new Request.Builder().url(url).get();
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String value = headers.optString(key, null);
                    if (value != null) req.header(key, value);
                }
                req.header("Range", "bytes=0-" + (total - 1));
                req.header("Accept-Encoding", "identity");
                Call http = client.newCall(req.build());
                synchronized (downloads) {
                    hashes.put(id, http);
                    if (cancelledBeforeStart.remove(id)) http.cancel();
                }
                try (Response res = http.execute()) {
                    JSObject result = new JSObject();
                    result.put("status", res.code());
                    result.put("contentRange", orNull(res.header("Content-Range")));
                    ResponseBody body = res.body();
                    if (!res.isSuccessful() || body == null) {
                        result.put("body", body == null ? "" : readCapped(body, MAX_ERROR_BODY_BYTES));
                        call.resolve(result);
                        return;
                    }
                    if (res.code() != 206) {
                        call.resolve(result);
                        return;
                    }
                    RangeHasher.Progress onBytes = progress ? read -> {
                        JSObject update = new JSObject();
                        update.put("id", id);
                        update.put("bytes", read);
                        notifyListeners("hashProgress", update);
                    } : null;
                    RangeHasher.Result hashed;
                    try (InputStream in = body.byteStream()) {
                        hashed = RangeHasher.hash(in, total, onBytes);
                    }
                    result.put("sha256", hashed.sha256);
                    result.put("bytesRead", hashed.bytesRead);
                    result.put("overflow", hashed.overflow);
                    call.resolve(result);
                }
            } catch (Exception e) {
                Call http = hashes.get(id);
                if (http != null && http.isCanceled()) {
                    call.reject("Cancelled", "CANCELLED");
                    return;
                }
                Log.w(TAG, "hash from " + hostOf(url) + " failed: " + e.getClass().getSimpleName());
                call.reject("No answer", "NETWORK");
            } finally {
                hashes.remove(id);
                cancelledBeforeStart.remove(id);
            }
        }).start();
    }

    @PluginMethod
    public void cancelHash(PluginCall call) {
        String id = call.getString("id", "");
        synchronized (downloads) {
            Call http = hashes.get(id);
            if (http != null) http.cancel();
            else cancelledBeforeStart.add(id);
        }
        call.resolve();
    }

    /**
     * One S3 write op (LESE-397.1), built and signed by the app from the
     * connection's own bucket and folder. Only PUT, POST and DELETE with the
     * ops' query names; the body is the op's own text, or a range of a file
     * in the app's private storage, streamed from disk.
     */
    @PluginMethod
    public void write(PluginCall call) {
        String url = call.getString("url");
        String method = call.getString("method", "");
        String plainHttpHost = confirmedHosts.hostOf(call.getString("plainHttpGrant", null));
        if (!CleartextGuard.connectorMaySend(url, plainHttpHost) || !ConnectorWriteGuard.queryAllowed(url)) {
            call.reject("Write refused", "REFUSED");
            return;
        }
        RequestBody body;
        try {
            body = writeBody(method, call.getString("bodyText", null), call.getString("bodyBase64", null),
                    call.getString("filePath", null), call.getData().optLong("offset", -1),
                    call.getData().optLong("length", -1));
        } catch (IOException | IllegalArgumentException e) {
            call.reject("Write refused", "REFUSED");
            return;
        }
        JSObject headers = call.getObject("headers", new JSObject());
        RequestBody sent = body;

        new Thread(() -> {
            try {
                Request.Builder req = new Request.Builder().url(url).method(method, sent);
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String value = headers.optString(key, null);
                    if (value != null) req.header(key, value);
                }
                OkHttpClient writer = client.newBuilder()
                        .writeTimeout(60, TimeUnit.SECONDS)
                        .readTimeout(120, TimeUnit.SECONDS)
                        .build();
                try (Response res = writer.newCall(req.build()).execute()) {
                    JSObject result = new JSObject();
                    result.put("status", res.code());
                    result.put("etag", orNull(res.header("ETag")));
                    result.put("body", readCapped(res.body(), MAX_ERROR_BODY_BYTES));
                    call.resolve(result);
                }
            } catch (Exception e) {
                Log.w(TAG, "write to " + hostOf(url) + " failed: " + e.getClass().getSimpleName());
                call.reject("No answer", "NETWORK");
            }
        }).start();
    }

    private RequestBody writeBody(String method, String text, String base64, String path, long offset, long length)
            throws IOException {
        switch (ConnectorWriteGuard.bodyOf(method, text, base64, path, offset, length)) {
            case NONE:
                return null;
            case EMPTY:
                return RequestBody.create(new byte[0], null);
            case TEXT:
                return RequestBody.create(text.getBytes(StandardCharsets.UTF_8), MediaType.get("application/xml"));
            case INLINE:
                return RequestBody.create(Base64.decode(base64, Base64.NO_WRAP), null);
            default:
                File file = ConnectorWriteGuard.fileInside(path, offset, length,
                        getContext().getFilesDir(), getContext().getCacheDir());
                return new FileRangeBody(file, offset, length);
        }
    }

    private static final class FileRangeBody extends RequestBody {
        private final File file;
        private final long offset;
        private final long length;

        FileRangeBody(File file, long offset, long length) {
            this.file = file;
            this.offset = offset;
            this.length = length;
        }

        @Override
        public MediaType contentType() {
            return null;
        }

        @Override
        public long contentLength() {
            return length;
        }

        @Override
        public void writeTo(BufferedSink sink) throws IOException {
            try (RandomAccessFile in = new RandomAccessFile(file, "r")) {
                in.seek(offset);
                byte[] buffer = new byte[64 * 1024];
                long left = length;
                while (left > 0) {
                    int n = in.read(buffer, 0, (int) Math.min(buffer.length, left));
                    if (n < 0) throw new IOException("file shorter than its range");
                    sink.write(buffer, 0, n);
                    left -= n;
                }
            }
        }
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
