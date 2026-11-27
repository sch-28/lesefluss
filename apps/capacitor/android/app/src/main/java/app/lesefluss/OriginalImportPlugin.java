package app.lesefluss;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.Process;
import android.os.RemoteException;
import android.os.StatFs;
import android.system.ErrnoException;
import android.system.OsConstants;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.security.MessageDigest;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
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

    /** A conversion that, once its source is open, reports nothing for this long is taken as stuck in the decoder. */
    private static final long STALL_MS = 60_000;

    private final Map<String, AtomicBoolean> cancels = new ConcurrentHashMap<>();
    // One at a time: a cancel or a stall kills the whole :cbr process.
    private final ExecutorService conversions = Executors.newSingleThreadExecutor();

    private InputStream open(String from) throws Exception {
        return CbrService.open(getContext(), from);
    }

    static boolean isDiskFull(Throwable e) {
        for (; e != null; e = e.getCause()) {
            if (e instanceof ErrnoException && ((ErrnoException) e).errno == OsConstants.ENOSPC) return true;
            String message = e.getMessage();
            if (message != null && message.contains("ENOSPC")) return true;
        }
        return false;
    }

    static String hex(byte[] digest) {
        StringBuilder out = new StringBuilder();
        for (byte b : digest) out.append(String.format("%02x", b));
        return out.toString();
    }

    /** `to` resolved inside the files dir (Directory.Data), or null with the call rejected. */
    private File targetIn(PluginCall call, String to) {
        try {
            File base = getContext().getFilesDir().getCanonicalFile();
            File target = new File(base, to).getCanonicalFile();
            if (target.getPath().startsWith(base.getPath() + File.separator)) return target;
            call.reject("target outside app storage");
        } catch (Exception e) {
            call.reject("bad target", e);
        }
        return null;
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
        File target = targetIn(call, to);
        if (target == null) return;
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
                            progress(id, size);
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

    private void progress(String id, long bytes) {
        JSObject progress = new JSObject();
        progress.put("id", id);
        progress.put("bytes", bytes);
        notifyListeners("progress", progress);
    }

    /**
     * Converts a picked RAR comic into a stored CBZ at `to` (relative to the
     * files dir) in the `:cbr` process (CbrService), hashing the picked file on
     * the way: `sourceSha256` is the .cbr's, `sha256` the CBZ's. A .cbr that is
     * really a zip is copied as it is. Rejects with an import-errors.ts code,
     * or COPY_FAILED for an unexpected failure; nothing is left at `to` then.
     */
    @PluginMethod
    public void convertCbr(PluginCall call) {
        String from = call.getString("from");
        String to = call.getString("to");
        String id = call.getString("id");
        long maxBytes = call.getData().optLong("maxBytes", -1);
        JSObject limits = call.getObject("limits");
        if (from == null || to == null || id == null || maxBytes <= 0 || limits == null) {
            call.reject("missing from, to, id, maxBytes or limits");
            return;
        }
        Bundle request = new Bundle();
        request.putString("from", from);
        request.putLong("maxBytes", maxBytes);
        request.putInt("entries", limits.optInt("entries", -1));
        request.putLong("entryBytes", limits.optLong("entryBytes", -1));
        request.putLong("totalBytes", limits.optLong("totalBytes", -1));
        request.putLong("ratio", limits.optLong("ratio", -1));
        if (request.getInt("entries") <= 0 || request.getLong("entryBytes") <= 0
                || request.getLong("totalBytes") <= 0 || request.getLong("ratio") <= 0) {
            call.reject("bad limits");
            return;
        }
        File part = targetIn(call, to);
        if (part == null) return;
        request.putString("part", part.getPath());
        AtomicBoolean cancelled = new AtomicBoolean(false);
        cancels.put(id, cancelled);
        conversions.execute(() -> {
            Bundle outcome = null;
            try {
                File dir = part.getParentFile();
                if (dir != null && !dir.isDirectory() && !dir.mkdirs()) throw new IllegalStateException("no dir");
                outcome = convertInService(id, request, cancelled);
            } catch (Exception e) {
                outcome = new Bundle();
                outcome.putString("code", "COPY_FAILED");
            } finally {
                cancels.remove(id);
                String code = outcome == null ? "COPY_FAILED" : outcome.getString("code");
                if (code != null) {
                    part.delete();
                    call.reject(code, code);
                } else {
                    JSObject result = new JSObject();
                    result.put("sourceSha256", outcome.getString("sourceSha256"));
                    result.put("sha256", outcome.getString("sha256"));
                    result.put("size", outcome.getLong("size"));
                    call.resolve(result);
                }
            }
        });
    }

    /** The service's outcome; `code` is set for every failure, a crash of the `:cbr` process included. */
    private Bundle convertInService(String id, Bundle request, AtomicBoolean cancelled) throws InterruptedException {
        AtomicReference<Bundle> outcome = new AtomicReference<>();
        CountDownLatch finished = new CountDownLatch(1);
        AtomicInteger pid = new AtomicInteger();
        AtomicBoolean opened = new AtomicBoolean(false);
        AtomicLong lastHeard = new AtomicLong(System.currentTimeMillis());
        long[] reported = {0};
        Messenger replies = new Messenger(new Handler(Looper.getMainLooper(), message -> {
            pid.set(message.arg1);
            lastHeard.set(System.currentTimeMillis());
            if (message.what == CbrService.OPENED) opened.set(true);
            if (message.what == CbrService.PROGRESS) {
                long bytes = message.getData().getLong("bytes");
                if (bytes - reported[0] >= PROGRESS_EVERY_BYTES) {
                    reported[0] = bytes;
                    progress(id, bytes);
                }
            } else if (message.what == CbrService.DONE || message.what == CbrService.FAILED) {
                outcome.compareAndSet(null, message.getData());
                finished.countDown();
            }
            return true;
        }));
        ServiceConnection connection = new ServiceConnection() {
            @Override
            public void onServiceConnected(ComponentName name, IBinder binder) {
                Message message = Message.obtain(null, CbrService.CONVERT);
                message.setData(request);
                message.replyTo = replies;
                try {
                    new Messenger(binder).send(message);
                } catch (RemoteException e) {
                    fail("COMIC_DAMAGED");
                }
            }

            @Override
            public void onServiceDisconnected(ComponentName name) {
                fail("COMIC_DAMAGED");
            }

            @Override
            public void onBindingDied(ComponentName name) {
                fail("COMIC_DAMAGED");
            }

            @Override
            public void onNullBinding(ComponentName name) {
                fail("COPY_FAILED");
            }

            private void fail(String code) {
                Bundle failed = new Bundle();
                failed.putString("code", code);
                outcome.compareAndSet(null, failed);
                finished.countDown();
            }
        };
        Context context = getContext();
        if (!context.bindService(new Intent(context, CbrService.class), connection, Context.BIND_AUTO_CREATE)) {
            context.unbindService(connection);
            Bundle failed = new Bundle();
            failed.putString("code", "COPY_FAILED");
            return failed;
        }
        try {
            while (!finished.await(1, TimeUnit.SECONDS)) {
                boolean silent = System.currentTimeMillis() - lastHeard.get() > STALL_MS;
                // A provider may take long to open a file it first downloads; only Cancel ends that wait.
                String stop = cancelled.get() ? "CANCELLED" : opened.get() && silent ? "COMIC_DAMAGED" : null;
                if (stop == null) continue;
                // Until the service has said STARTED it may still create the part, so wait for its pid.
                if (pid.get() == 0 && !silent) continue;
                Bundle stopped = new Bundle();
                stopped.putString("code", stop);
                outcome.compareAndSet(null, stopped);
                if (pid.get() > 0) Process.killProcess(pid.get());
                break;
            }
        } finally {
            context.unbindService(connection);
        }
        return outcome.get();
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
