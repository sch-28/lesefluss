package app.lesefluss;

import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.function.BooleanSupplier;
import me.zhanghai.android.libarchive.Archive;
import me.zhanghai.android.libarchive.ArchiveEntry;
import me.zhanghai.android.libarchive.ArchiveException;

/**
 * A RAR archive's entries through libarchive, read from a stream in one pass:
 * only the RAR and RAR5 readers are enabled and no filters, so nothing else
 * libarchive can parse is reachable from a picked file.
 */
final class LibarchiveEntries implements CbrToCbz.Entries, AutoCloseable {

    private static final int READ_BYTES = 1 << 20;

    private final InputStream source;
    private final long maxSourceBytes;
    private final BooleanSupplier cancelled;
    private final byte[] readBuffer = new byte[READ_BYTES];
    private long archive;
    private long consumed;
    /** Why a read stopped from our side; libarchive only sees that it failed. */
    private String failure;

    LibarchiveEntries(InputStream source, long maxSourceBytes, BooleanSupplier cancelled) throws ArchiveException {
        this.source = source;
        this.maxSourceBytes = maxSourceBytes;
        this.cancelled = cancelled;
        archive = Archive.readNew();
        try {
            Archive.readSupportFormatRar(archive);
            Archive.readSupportFormatRar5(archive);
        } catch (ArchiveException e) {
            close();
            throw e;
        }
    }

    void open() throws ArchiveException {
        Archive.readOpen(archive, null, null, (a, data) -> fill(), null);
    }

    private ByteBuffer fill() throws ArchiveException {
        if (cancelled.getAsBoolean()) throw stop("CANCELLED");
        int n;
        try {
            n = source.read(readBuffer);
        } catch (IOException e) {
            failure = OriginalImportPlugin.isDiskFull(e) ? "STORAGE_FULL" : "FILE_READ_FAILED";
            throw new ArchiveException(Archive.ERRNO_FATAL, "read failed", e);
        }
        if (n <= 0) return null;
        consumed += n;
        if (consumed > maxSourceBytes) throw stop("COMIC_TOO_LARGE");
        return ByteBuffer.wrap(readBuffer, 0, n);
    }

    private ArchiveException stop(String code) {
        failure = code;
        return new ArchiveException(Archive.ERRNO_FATAL, code);
    }

    @Override
    public CbrToCbz.Entry next() throws IOException {
        long entry = Archive.readNextHeader(archive);
        if (entry == 0) return null;
        String name = ArchiveEntry.pathnameUtf8(entry);
        if (name == null) {
            byte[] raw = ArchiveEntry.pathname(entry);
            name = raw == null ? null : new String(raw, StandardCharsets.UTF_8);
        }
        boolean isFile = ArchiveEntry.filetype(entry) == ArchiveEntry.AE_IFREG;
        return new CbrToCbz.Entry(name, isFile, ArchiveEntry.isEncrypted(entry));
    }

    @Override
    public int read(byte[] buffer) throws IOException {
        ByteBuffer into = ByteBuffer.wrap(buffer);
        Archive.readData(archive, into);
        return into.position() == 0 ? -1 : into.position();
    }

    @Override
    public void skip() throws IOException {
        Archive.readDataSkip(archive);
    }

    @Override
    public long consumed() {
        return consumed;
    }

    /** Reads what libarchive left of the source, so the caller's digest covers the whole file. */
    void drain() throws IOException, CbrToCbz.Refused {
        int n;
        while ((n = source.read(readBuffer)) > 0) {
            if (cancelled.getAsBoolean()) throw new CbrToCbz.Refused("CANCELLED");
            consumed += n;
            if (consumed > maxSourceBytes) throw new CbrToCbz.Refused("COMIC_TOO_LARGE");
        }
    }

    /**
     * The import's code for a failure: ours first (cancel, size, I/O), else what
     * libarchive's message says about the archive.
     */
    String codeFor(ArchiveException e) {
        if (failure != null) return failure;
        String message = e.getMessage() == null ? "" : e.getMessage().toLowerCase(Locale.ROOT);
        if (message.contains("encrypt") || message.contains("password")) return "COMIC_ENCRYPTED";
        if (message.contains("unsupported") || message.contains("not supported")
                || message.contains("unavailable")) return "COMIC_UNSUPPORTED";
        return "COMIC_DAMAGED";
    }

    @Override
    public void close() {
        if (archive == 0) return;
        try {
            Archive.readFree(archive);
        } catch (ArchiveException ignored) {
        }
        archive = 0;
    }
}
