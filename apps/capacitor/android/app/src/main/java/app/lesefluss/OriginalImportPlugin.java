package app.lesefluss;

import android.net.Uri;
import android.os.StatFs;
import android.system.ErrnoException;
import android.system.OsConstants;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.security.MessageDigest;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Copies a picked file into app storage and hashes it on the way, without the
 * bytes ever crossing the bridge: a page book can be far larger than the
 * WebView could hold. A 1 MB buffer measured fastest in spike LESE-262.22.
 */
@CapacitorPlugin(name = "OriginalImport")
public class OriginalImportPlugin extends Plugin {

    private static final int BUFFER_BYTES = 1 << 20;
    private static final long PROGRESS_EVERY_BYTES = 8L << 20;

    private final Map<String, AtomicBoolean> cancels = new ConcurrentHashMap<>();

    private InputStream open(String from) throws Exception {
        if (from.startsWith("content://")) {
            InputStream in = getContext().getContentResolver().openInputStream(Uri.parse(from));
            if (in == null) throw new IllegalStateException("no stream for " + from);
            return in;
        }
        if (from.startsWith("file://")) from = Uri.parse(from).getPath();
        return new FileInputStream(from);
    }

    private static boolean isDiskFull(Throwable e) {
        for (; e != null; e = e.getCause()) {
            if (e instanceof ErrnoException && ((ErrnoException) e).errno == OsConstants.ENOSPC) return true;
            String message = e.getMessage();
            if (message != null && message.contains("ENOSPC")) return true;
        }
        return false;
    }

    private static String hex(byte[] digest) {
        StringBuilder out = new StringBuilder();
        for (byte b : digest) out.append(String.format("%02x", b));
        return out.toString();
    }

    /** A copy past `maxBytes` stops with FILE_TOO_LARGE: a provider may understate the size, or not know it. */
    private static final class TooLarge extends Exception {}

    /** `to` is relative to the files dir (Directory.Data) and must stay inside it. */
    @PluginMethod
    public void copy(PluginCall call) {
        String from = call.getString("from");
        String to = call.getString("to");
        String id = call.getString("id");
        // getLong rejects any number small enough to arrive as an Integer from JS.
        long maxBytes = call.getData().optLong("maxBytes", -1);
        if (from == null || to == null || id == null || maxBytes <= 0) {
            call.reject("missing from, to, id or maxBytes");
            return;
        }
        File target;
        try {
            File base = getContext().getFilesDir().getCanonicalFile();
            target = new File(base, to).getCanonicalFile();
            if (!target.getPath().startsWith(base.getPath() + File.separator)) {
                call.reject("target outside app storage");
                return;
            }
        } catch (Exception e) {
            call.reject("bad target", e);
            return;
        }
        AtomicBoolean cancelled = new AtomicBoolean(false);
        cancels.put(id, cancelled);
        final File part = target;
        new Thread(() -> {
            boolean ok = false;
            try {
                File dir = part.getParentFile();
                if (dir != null && !dir.isDirectory() && !dir.mkdirs()) throw new IllegalStateException("no dir");
                try (InputStream in = open(from); FileOutputStream out = new FileOutputStream(part)) {
                    MessageDigest digest = MessageDigest.getInstance("SHA-256");
                    byte[] buffer = new byte[BUFFER_BYTES];
                    long size = 0;
                    long reported = 0;
                    int n;
                    while ((n = in.read(buffer)) != -1) {
                        if (cancelled.get()) {
                            call.reject("CANCELLED", "CANCELLED");
                            return;
                        }
                        if (size + n > maxBytes) throw new TooLarge();
                        out.write(buffer, 0, n);
                        digest.update(buffer, 0, n);
                        size += n;
                        if (size - reported >= PROGRESS_EVERY_BYTES) {
                            reported = size;
                            JSObject progress = new JSObject();
                            progress.put("id", id);
                            progress.put("bytes", size);
                            notifyListeners("progress", progress);
                        }
                    }
                    out.getFD().sync();
                    JSObject result = new JSObject();
                    result.put("sha256", hex(digest.digest()));
                    result.put("size", size);
                    ok = true;
                    call.resolve(result);
                }
            } catch (Exception e) {
                String code = e instanceof TooLarge ? "FILE_TOO_LARGE" : isDiskFull(e) ? "STORAGE_FULL" : "COPY_FAILED";
                call.reject(code, code, e);
            } finally {
                cancels.remove(id);
                if (!ok) part.delete();
            }
        }).start();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        AtomicBoolean cancelled = cancels.get(call.getString("id", ""));
        if (cancelled != null) cancelled.set(true);
        call.resolve();
    }

    @PluginMethod
    public void freeBytes(PluginCall call) {
        JSObject result = new JSObject();
        result.put("bytes", new StatFs(getContext().getFilesDir().getPath()).getAvailableBytes());
        call.resolve(result);
    }
}
