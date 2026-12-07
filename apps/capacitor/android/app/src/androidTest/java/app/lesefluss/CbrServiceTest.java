package app.lesefluss;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Message;
import android.os.Messenger;
import android.os.Process;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.nio.file.Files;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.Test;
import org.junit.runner.RunWith;

/** The conversion runs in the `:cbr` process, out of the app's own heap. */
@RunWith(AndroidJUnit4.class)
public class CbrServiceTest {

    private static Message convert(Context context, File cbr, File part) throws Exception {
        BlockingQueue<Message> replies = new LinkedBlockingQueue<>();
        HandlerThread thread = new HandlerThread("replies");
        thread.start();
        Messenger replyTo = new Messenger(new Handler(thread.getLooper(), m -> {
            if (m.what == CbrService.DONE || m.what == CbrService.FAILED) replies.add(Message.obtain(m));
            return true;
        }));
        Bundle request = new Bundle();
        request.putString("from", "file://" + cbr.getPath());
        request.putString("part", part.getPath());
        request.putLong("maxBytes", cbr.length());
        request.putInt("entries", 10_000);
        request.putLong("entryBytes", 64L << 20);
        request.putLong("totalBytes", 1L << 30);
        request.putLong("ratio", 100);
        ServiceConnection connection = new ServiceConnection() {
            @Override
            public void onServiceConnected(ComponentName name, IBinder binder) {
                Message message = Message.obtain(null, CbrService.CONVERT);
                message.setData(request);
                message.replyTo = replyTo;
                try {
                    new Messenger(binder).send(message);
                } catch (Exception e) {
                    throw new IllegalStateException(e);
                }
            }

            @Override
            public void onServiceDisconnected(ComponentName name) {}
        };
        assertTrue(context.bindService(new Intent(context, CbrService.class), connection, Context.BIND_AUTO_CREATE));
        try {
            Message reply = replies.poll(30, TimeUnit.SECONDS);
            assertTrue("no reply", reply != null);
            return reply;
        } finally {
            context.unbindService(connection);
            thread.quit();
        }
    }

    @Test
    public void convertsInItsOwnProcess() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        File cbr = new File(context.getCacheDir(), "service-test.cbr");
        File part = new File(context.getFilesDir(), "service-test.part");
        byte[] bytes = LibarchiveRarTest.storedRar5(LibarchiveRarTest.COMIC_NAMES, LibarchiveRarTest.COMIC_FILES);
        Files.write(cbr.toPath(), bytes);
        try {
            Message reply = convert(context, cbr, part);
            assertEquals(CbrService.DONE, reply.what);
            assertNotEquals(Process.myPid(), reply.arg1);
            assertEquals(LibarchiveRarTest.sha256(bytes), reply.getData().getString("sourceSha256"));
            assertEquals(LibarchiveRarTest.sha256(Files.readAllBytes(part.toPath())), reply.getData().getString("sha256"));
            assertProcessEnds(reply.arg1);
        } finally {
            cbr.delete();
            part.delete();
        }
    }

    /** Unbinding ends the `:cbr` process, so nothing keeps decoding once the app stops listening. */
    private static void assertProcessEnds(int pid) throws InterruptedException {
        File proc = new File("/proc/" + pid);
        for (int i = 0; i < 50 && proc.exists(); i++) Thread.sleep(100);
        assertFalse("the :cbr process outlived its binding", proc.exists());
    }

    @Test
    public void reportsARefusalWithItsCode() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        File cbr = new File(context.getCacheDir(), "service-test.cbr");
        File part = new File(context.getFilesDir(), "service-test.part");
        Files.write(cbr.toPath(), LibarchiveRarTest.bytes(500, 1));
        try {
            Message reply = convert(context, cbr, part);
            assertEquals(CbrService.FAILED, reply.what);
            assertEquals("COMIC_UNSUPPORTED", reply.getData().getString("code"));
            assertFalse(part.exists());
        } finally {
            cbr.delete();
        }
    }
}
