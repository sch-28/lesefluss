package app.lesefluss;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.Process;
import android.os.RemoteException;
import java.io.File;
import java.io.FileInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.function.BooleanSupplier;

/**
 * Runs one CBR conversion in the app's `:cbr` process. libarchive's RAR
 * readers parse untrusted input in native code, and the libarchive in
 * libarchive-android 1.1.6 (3.8.1) misses later upstream RAR fixes (a heap
 * over-read, an endless decode loop): here a fault can only reach this
 * process's heap, and the app can kill the process when it stops answering.
 */
public class CbrService extends Service {

    static final int CONVERT = 1;
    static final int STARTED = 2;
    static final int PROGRESS = 3;
    static final int DONE = 4;
    static final int FAILED = 5;
    /** The source is open: from here on, silence means the decoder is stuck. */
    static final int OPENED = 6;
    static final int ALIVE = 7;

    private static final long ALIVE_EVERY_MS = 1_000;

    private final Messenger messenger = new Messenger(new Handler(Looper.getMainLooper(), this::handle));

    @Override
    public IBinder onBind(Intent intent) {
        return messenger.getBinder();
    }

    // The app unbinds on every outcome; a conversion still running then has no one to report to.
    @Override
    public boolean onUnbind(Intent intent) {
        Process.killProcess(Process.myPid());
        return false;
    }

    private boolean handle(Message message) {
        if (message.what != CONVERT || message.replyTo == null) return false;
        Messenger reply = message.replyTo;
        Bundle request = message.getData();
        new Thread(() -> convert(reply, request)).start();
        return true;
    }

    private void convert(Messenger reply, Bundle request) {
        send(reply, STARTED, null);
        Bundle outcome = new Bundle();
        int what = FAILED;
        try {
            CbrToCbz.Limits limits = new CbrToCbz.Limits(request.getInt("entries"), request.getLong("entryBytes"),
                    request.getLong("totalBytes"), request.getLong("ratio"));
            InputStream source = open(this, request.getString("from"));
            send(reply, OPENED, null);
            long[] lastAlive = {0};
            BooleanSupplier alive = () -> {
                long now = System.currentTimeMillis();
                if (now - lastAlive[0] >= ALIVE_EVERY_MS) {
                    lastAlive[0] = now;
                    send(reply, ALIVE, null);
                }
                return false;
            };
            CbrConversion.Result result = CbrConversion.run(new Heartbeat(source, alive),
                    new File(request.getString("part")), request.getLong("maxBytes"), limits, alive,
                    at -> {
                        Bundle progress = new Bundle();
                        progress.putLong("bytes", at);
                        send(reply, PROGRESS, progress);
                    });
            outcome.putString("sha256", result.sha256);
            outcome.putString("sourceSha256", result.sourceSha256);
            outcome.putLong("size", result.size);
            what = DONE;
        } catch (CbrToCbz.Refused e) {
            outcome.putString("code", e.code);
        } catch (Exception e) {
            outcome.putString("code", OriginalImportPlugin.isDiskFull(e) ? "STORAGE_FULL" : "COPY_FAILED");
        }
        send(reply, what, outcome);
    }

    private static void send(Messenger to, int what, Bundle data) {
        Message message = Message.obtain(null, what, Process.myPid(), 0);
        if (data != null) message.setData(data);
        try {
            to.send(message);
        } catch (RemoteException ignored) {
            // The app side is gone: its unbind ends this process, and it removes the part itself.
        }
    }

    /** Reports each read of the source, so a slow provider is told apart from a stuck decoder. */
    private static final class Heartbeat extends FilterInputStream {
        private final BooleanSupplier alive;

        Heartbeat(InputStream in, BooleanSupplier alive) {
            super(in);
            this.alive = alive;
        }

        @Override
        public int read() throws IOException {
            alive.getAsBoolean();
            return super.read();
        }

        @Override
        public int read(byte[] into, int offset, int length) throws IOException {
            alive.getAsBoolean();
            return super.read(into, offset, length);
        }

        @Override
        public long skip(long n) throws IOException {
            alive.getAsBoolean();
            return super.skip(n);
        }
    }

    static InputStream open(Context context, String from) throws Exception {
        if (from.startsWith("content://")) {
            InputStream in = context.getContentResolver().openInputStream(Uri.parse(from));
            if (in == null) throw new IllegalStateException("no stream for " + from);
            return in;
        }
        if (from.startsWith("file://")) from = Uri.parse(from).getPath();
        return new FileInputStream(from);
    }
}
