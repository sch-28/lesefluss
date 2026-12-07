package app.lesefluss;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.SequenceInputStream;
import java.nio.channels.FileChannel;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.util.function.BooleanSupplier;
import me.zhanghai.android.libarchive.ArchiveException;

/**
 * A picked .cbr turned into a stored CBZ at `part`, in one pass over the
 * source, which is hashed on the way. A .cbr that is really a zip is copied as
 * it is. On any failure `part` is gone again and the failure is a `Refused`
 * with an import-errors.ts code, except an unexpected one.
 */
final class CbrConversion {

    static final class Result {
        final String sha256;
        final String sourceSha256;
        final long size;

        Result(String sha256, String sourceSha256, long size) {
            this.sha256 = sha256;
            this.sourceSha256 = sourceSha256;
            this.size = size;
        }
    }

    private static final int BUFFER_BYTES = 1 << 20;

    private CbrConversion() {}

    static Result run(InputStream source, File part, long maxSourceBytes, CbrToCbz.Limits limits,
            BooleanSupplier cancelled, CbrToCbz.Progress onRead) throws Exception {
        boolean ok = false;
        LibarchiveEntries entries = null;
        try {
            MessageDigest sourceDigest = MessageDigest.getInstance("SHA-256");
            try (InputStream in = new DigestInputStream(source, sourceDigest);
                    FileOutputStream file = new FileOutputStream(part);
                    FileChannel channel = file.getChannel()) {
                byte[] head = new byte[RarHead.BYTES];
                int headLength = readUpTo(in, head);
                RarHead.Kind kind = RarHead.of(head, headLength);
                if (kind == RarHead.Kind.VOLUME) throw new CbrToCbz.Refused("CBR_MULTIVOLUME");
                if (kind == RarHead.Kind.ENCRYPTED) throw new CbrToCbz.Refused("COMIC_ENCRYPTED");
                if (kind == RarHead.Kind.OTHER) throw new CbrToCbz.Refused("COMIC_UNSUPPORTED");
                InputStream whole = new SequenceInputStream(new ByteArrayInputStream(head, 0, headLength), in);
                if (kind == RarHead.Kind.ZIP) {
                    copy(whole, file, maxSourceBytes, cancelled, onRead);
                } else {
                    entries = new LibarchiveEntries(whole, maxSourceBytes, cancelled);
                    entries.open();
                    int pages = CbrToCbz.convert(entries, new StoredZipWriter(channel), limits,
                            CbrToCbz::isKept, cancelled, onRead);
                    if (pages == 0) throw new CbrToCbz.Refused("COMIC_NO_PAGES");
                    entries.drain();
                }
                file.getFD().sync();
            }
            Result result = new Result(sha256Of(part, cancelled),
                    OriginalImportPlugin.hex(sourceDigest.digest()), part.length());
            ok = true;
            return result;
        } catch (ArchiveException e) {
            throw new CbrToCbz.Refused(entries != null ? entries.codeFor(e) : "COMIC_DAMAGED");
        } finally {
            if (entries != null) entries.close();
            if (!ok) part.delete();
        }
    }

    private static int readUpTo(InputStream in, byte[] into) throws IOException {
        int length = 0;
        for (int n; length < into.length && (n = in.read(into, length, into.length - length)) != -1; ) length += n;
        return length;
    }

    private static void copy(InputStream in, FileOutputStream out, long maxBytes, BooleanSupplier cancelled,
            CbrToCbz.Progress onRead) throws IOException, CbrToCbz.Refused {
        byte[] buffer = new byte[BUFFER_BYTES];
        long size = 0;
        for (int n; (n = in.read(buffer)) != -1; ) {
            if (cancelled.getAsBoolean()) throw new CbrToCbz.Refused("CANCELLED");
            size += n;
            if (size > maxBytes) throw new CbrToCbz.Refused("COMIC_TOO_LARGE");
            out.write(buffer, 0, n);
            onRead.at(size);
        }
    }

    private static String sha256Of(File file, BooleanSupplier cancelled) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[BUFFER_BYTES];
        try (InputStream in = new FileInputStream(file)) {
            for (int n; (n = in.read(buffer)) != -1; ) {
                if (cancelled.getAsBoolean()) throw new CbrToCbz.Refused("CANCELLED");
                digest.update(buffer, 0, n);
            }
        }
        return OriginalImportPlugin.hex(digest.digest());
    }
}
