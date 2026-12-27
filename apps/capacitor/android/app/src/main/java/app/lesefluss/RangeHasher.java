package app.lesefluss;

import java.io.IOException;
import java.io.InputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/**
 * SHA-256 of the first `expected` bytes of a stream, read through one small
 * buffer. Reads one byte past `expected` to tell a longer answer apart, which
 * is never hashed.
 */
final class RangeHasher {

    interface Progress {
        void bytes(long read);
    }

    static final class Result {
        final String sha256;
        final long bytesRead;
        final boolean overflow;

        Result(String sha256, long bytesRead, boolean overflow) {
            this.sha256 = sha256;
            this.bytesRead = bytesRead;
            this.overflow = overflow;
        }
    }

    static final int BUFFER_BYTES = 64 * 1024;
    private static final long PROGRESS_BYTES = 4L * 1024 * 1024;
    private static final long PROGRESS_MS = 250;

    private RangeHasher() {}

    /** `progress` may be null; it is told at most every 4 MB or 250 ms. */
    static Result hash(InputStream in, long expected, Progress progress) throws IOException {
        MessageDigest digest;
        try {
            digest = MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IOException(e);
        }
        byte[] buffer = new byte[BUFFER_BYTES];
        long read = 0;
        long reported = 0;
        long reportedAt = System.currentTimeMillis();
        boolean overflow = false;
        int n;
        while ((n = in.read(buffer)) != -1) {
            int take = (int) Math.min(n, expected - read);
            if (take > 0) digest.update(buffer, 0, take);
            read += take;
            if (take < n) {
                overflow = true;
                break;
            }
            if (progress != null && read - reported > 0) {
                long now = System.currentTimeMillis();
                if (read - reported >= PROGRESS_BYTES || now - reportedAt >= PROGRESS_MS) {
                    reported = read;
                    reportedAt = now;
                    progress.bytes(read);
                }
            }
        }
        return new Result(hex(digest.digest()), read, overflow);
    }

    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) out.append(String.format("%02x", b & 0xff));
        return out.toString();
    }
}
