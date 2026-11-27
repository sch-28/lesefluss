package app.lesefluss;

import java.io.IOException;
import java.util.Locale;
import java.util.function.BooleanSupplier;
import java.util.function.Predicate;
import java.util.regex.Pattern;

/**
 * Copies a RAR comic's pages and ComicInfo.xml into a stored zip, entry by
 * entry, so memory stays one buffer whatever the archive's size. An entry's
 * name is only ever written into the zip, never used as a file path; the CBZ
 * import then reads that zip like any other, with its own checks.
 */
final class CbrToCbz {

    /** A refusal the import names to the user; `code` is one of import-errors.ts. */
    static final class Refused extends Exception {
        final String code;

        Refused(String code) {
            super(code);
            this.code = code;
        }
    }

    static final class Entry {
        final String name;
        final boolean isFile;
        final boolean isEncrypted;

        Entry(String name, boolean isFile, boolean isEncrypted) {
            this.name = name;
            this.isFile = isFile;
            this.isEncrypted = isEncrypted;
        }
    }

    interface Entries {
        /** The next entry, or null after the last. */
        Entry next() throws IOException;

        /** The current entry's next bytes into `buffer`; -1 at its end. */
        int read(byte[] buffer) throws IOException;

        void skip() throws IOException;

        /** Archive bytes read so far, the base of the inflation ratio. */
        long consumed();
    }

    static final class Limits {
        final int entries;
        final long entryBytes;
        final long totalBytes;
        final long ratio;

        Limits(int entries, long entryBytes, long totalBytes, long ratio) {
            this.entries = entries;
            this.entryBytes = entryBytes;
            this.totalBytes = totalBytes;
            this.ratio = ratio;
        }
    }

    private static final int BUFFER_BYTES = 1 << 20;
    /** Under this many archive bytes the ratio is not judged yet: a first header says little. */
    private static final long RATIO_FLOOR_BYTES = 1L << 20;
    private static final int MAX_NAME_CHARS = 1024;
    private static final Pattern PAGE = Pattern.compile(".*\\.(jpe?g|png|gif|webp)$", Pattern.CASE_INSENSITIVE);

    private CbrToCbz() {}

    static boolean isPage(String name) {
        return PAGE.matcher(name).matches();
    }

    /** Relative and without `..`, `.` or empty segments, as the CBZ import's own page filter wants them. */
    static boolean isPlainPath(String name) {
        if (name.isEmpty() || name.startsWith("/") || name.indexOf(':') >= 0 || name.indexOf('\0') >= 0) return false;
        for (String segment : name.split("/", -1)) {
            if (segment.isEmpty() || segment.equals(".") || segment.equals("..")) return false;
        }
        return true;
    }

    /** The pages and a ComicInfo.xml at the root, which is all the CBZ import reads. */
    static boolean isKept(String name) {
        return isPage(name) || name.toLowerCase(Locale.ROOT).equals("comicinfo.xml");
    }

    interface Progress {
        /** Archive bytes read so far, against the picked file's size. */
        void at(long consumed);
    }

    /**
     * Returns the number of pages written. Throws `Refused` with
     * `COMIC_ENCRYPTED`, `COMIC_DAMAGED` or `IMPORT_TOO_LARGE`, and with
     * `CANCELLED` once `cancelled` says so.
     */
    static int convert(Entries in, StoredZipWriter out, Limits limits, Predicate<String> keep,
            BooleanSupplier cancelled, Progress progress) throws IOException, Refused {
        byte[] buffer = new byte[BUFFER_BYTES];
        int seen = 0;
        int pages = 0;
        for (Entry entry = in.next(); entry != null; entry = in.next()) {
            if (cancelled.getAsBoolean()) throw new Refused("CANCELLED");
            if (++seen > limits.entries) throw new Refused("IMPORT_TOO_LARGE");
            if (entry.isEncrypted) throw new Refused("COMIC_ENCRYPTED");
            String name = entry.name == null ? null : entry.name.replace('\\', '/');
            if (!entry.isFile || name == null || !isPlainPath(name) || !keep.test(name)) {
                in.skip();
                continue;
            }
            if (name.length() > MAX_NAME_CHARS) throw new Refused("COMIC_DAMAGED");
            out.begin(name);
            long entryBytes = 0;
            for (int n = in.read(buffer); n >= 0; n = in.read(buffer)) {
                if (cancelled.getAsBoolean()) throw new Refused("CANCELLED");
                entryBytes += n;
                if (entryBytes > limits.entryBytes) throw new Refused("IMPORT_TOO_LARGE");
                out.write(buffer, 0, n);
                long total = out.bytesWritten();
                if (total > limits.totalBytes) throw new Refused("IMPORT_TOO_LARGE");
                if (total > limits.ratio * Math.max(in.consumed(), RATIO_FLOOR_BYTES))
                    throw new Refused("IMPORT_TOO_LARGE");
                progress.at(in.consumed());
            }
            out.end();
            if (isPage(name)) pages++;
        }
        out.finish();
        if (out.bytesWritten() > limits.totalBytes) throw new Refused("IMPORT_TOO_LARGE");
        return pages;
    }
}
