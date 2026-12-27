package app.lesefluss;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

import org.junit.Test;

public class RangeHasherTest {
    /** The same vector and digest as remote-file.test.ts: native and JS hashes must agree. */
    private static final int VECTOR_BYTES = 20 * 1024 * 1024 + 3;
    private static final String VECTOR_SHA256 =
            "860fa6e9aa28eb415cecbf0ccf1ada3b5a22b44fece9d65df1a71fafd9a007ff";

    private static byte[] vector(int length) {
        byte[] bytes = new byte[length];
        for (int i = 0; i < length; i++) bytes[i] = (byte) (i * 31 + 7);
        return bytes;
    }

    /** Hands out a few bytes per read, like a network stream does. */
    private static InputStream trickle(byte[] bytes) {
        return new ByteArrayInputStream(bytes) {
            @Override
            public synchronized int read(byte[] b, int off, int len) {
                return super.read(b, off, Math.min(len, 7919));
            }
        };
    }

    @Test
    public void hashesTheSharedVectorLikeJs() throws IOException {
        RangeHasher.Result result = RangeHasher.hash(trickle(vector(VECTOR_BYTES)), VECTOR_BYTES, null);
        assertEquals(VECTOR_SHA256, result.sha256);
        assertEquals(VECTOR_BYTES, result.bytesRead);
        assertFalse(result.overflow);
    }

    @Test
    public void aLongerAnswerIsOverflowAndNeverHashedPastTheEnd() throws IOException {
        RangeHasher.Result result = RangeHasher.hash(trickle(vector(1001)), 1000, null);
        assertTrue(result.overflow);
        assertEquals(1000, result.bytesRead);
        assertEquals("5097e7d587352f5097062ae679f37bda5802d9f875aba14c8cb4d1a188ada179", result.sha256);
    }

    @Test
    public void aShorterAnswerSaysHowMuchCame() throws IOException {
        RangeHasher.Result result = RangeHasher.hash(trickle(vector(1000)), 5000, null);
        assertFalse(result.overflow);
        assertEquals(1000, result.bytesRead);
    }

    @Test
    public void progressComesInSteadyStepsNotPerBuffer() throws IOException {
        List<Long> seen = new ArrayList<>();
        RangeHasher.hash(new ByteArrayInputStream(vector(VECTOR_BYTES)), VECTOR_BYTES, seen::add);
        assertTrue(seen.size() >= 4);
        assertTrue(seen.size() <= VECTOR_BYTES / RangeHasher.BUFFER_BYTES / 8);
    }

    @Test(expected = IOException.class)
    public void aBrokenStreamThrows() throws IOException {
        InputStream broken = new InputStream() {
            int left = 100_000;

            @Override
            public int read() throws IOException {
                if (left-- <= 0) throw new IOException("Canceled");
                return 1;
            }
        };
        RangeHasher.hash(broken, 1_000_000, null);
    }
}
