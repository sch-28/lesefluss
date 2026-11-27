package app.lesefluss;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.CRC32;

/**
 * Writes a zip of stored (uncompressed) entries. Each local header is written
 * first and its CRC and sizes patched in once the entry is done, so the result
 * carries no data descriptors and any zip reader opens it, not only ones that
 * read the central directory. No zip64: the caller caps the entries in total below 4 GB.
 */
final class StoredZipWriter {

    private static final int LOCAL_SIGNATURE = 0x04034b50;
    private static final int CENTRAL_SIGNATURE = 0x02014b50;
    private static final int END_SIGNATURE = 0x06054b50;
    private static final int LOCAL_HEADER_BYTES = 30;
    private static final int CENTRAL_HEADER_BYTES = 46;
    private static final int END_BYTES = 22;
    private static final short VERSION = 20;
    private static final short UTF8_NAMES = 0x0800;
    /** 1980-01-01, the earliest DOS date: the CBZ is the same bytes whenever it is converted. */
    private static final short DOS_DATE = 0x21;
    private static final long U32_MAX = 0xffffffffL;
    private static final int MAX_ENTRIES = 0xffff;

    private static final class Written {
        final byte[] name;
        final long offset;
        final long crc;
        final long size;

        Written(byte[] name, long offset, long crc, long size) {
            this.name = name;
            this.offset = offset;
            this.crc = crc;
            this.size = size;
        }
    }

    private final FileChannel out;
    private final List<Written> written = new ArrayList<>();
    private final CRC32 crc = new CRC32();
    private byte[] name;
    private long headerAt = -1;
    private long size;

    StoredZipWriter(FileChannel out) {
        this.out = out;
    }

    long bytesWritten() throws IOException {
        return out.position();
    }

    void begin(String entryName) throws IOException {
        if (headerAt >= 0) throw new IllegalStateException("entry still open");
        if (written.size() >= MAX_ENTRIES) throw new IOException("too many entries");
        name = entryName.getBytes(StandardCharsets.UTF_8);
        if (name.length > 0xffff) throw new IOException("name too long");
        headerAt = out.position();
        crc.reset();
        size = 0;
        writeFully(localHeader(0, 0));
    }

    void write(byte[] bytes, int offset, int length) throws IOException {
        if (headerAt < 0) throw new IllegalStateException("no entry open");
        crc.update(bytes, offset, length);
        size += length;
        writeFully(ByteBuffer.wrap(bytes, offset, length));
    }

    void end() throws IOException {
        if (headerAt < 0) throw new IllegalStateException("no entry open");
        long end = out.position();
        if (end > U32_MAX) throw new IOException("archive too large");
        ByteBuffer patch = ByteBuffer.allocate(12).order(ByteOrder.LITTLE_ENDIAN);
        patch.putInt((int) crc.getValue()).putInt((int) size).putInt((int) size).flip();
        while (patch.hasRemaining()) out.write(patch, headerAt + 14 + patch.position());
        written.add(new Written(name, headerAt, crc.getValue(), size));
        headerAt = -1;
    }

    void finish() throws IOException {
        if (headerAt >= 0) throw new IllegalStateException("entry still open");
        long directoryAt = out.position();
        for (Written entry : written) {
            ByteBuffer header = ByteBuffer.allocate(CENTRAL_HEADER_BYTES + entry.name.length)
                    .order(ByteOrder.LITTLE_ENDIAN);
            header.putInt(CENTRAL_SIGNATURE).putShort(VERSION).putShort(VERSION)
                    .putShort(UTF8_NAMES).putShort((short) 0).putShort((short) 0).putShort(DOS_DATE)
                    .putInt((int) entry.crc).putInt((int) entry.size).putInt((int) entry.size)
                    .putShort((short) entry.name.length).putShort((short) 0).putShort((short) 0)
                    .putShort((short) 0).putShort((short) 0).putInt(0).putInt((int) entry.offset)
                    .put(entry.name).flip();
            writeFully(header);
        }
        long directoryEnd = out.position();
        if (directoryEnd > U32_MAX) throw new IOException("archive too large");
        ByteBuffer end = ByteBuffer.allocate(END_BYTES).order(ByteOrder.LITTLE_ENDIAN);
        end.putInt(END_SIGNATURE).putShort((short) 0).putShort((short) 0)
                .putShort((short) written.size()).putShort((short) written.size())
                .putInt((int) (directoryEnd - directoryAt)).putInt((int) directoryAt)
                .putShort((short) 0).flip();
        writeFully(end);
    }

    private ByteBuffer localHeader(long entryCrc, long entrySize) {
        ByteBuffer header = ByteBuffer.allocate(LOCAL_HEADER_BYTES + name.length).order(ByteOrder.LITTLE_ENDIAN);
        header.putInt(LOCAL_SIGNATURE).putShort(VERSION).putShort(UTF8_NAMES).putShort((short) 0)
                .putShort((short) 0).putShort(DOS_DATE).putInt((int) entryCrc).putInt((int) entrySize)
                .putInt((int) entrySize).putShort((short) name.length).putShort((short) 0).put(name).flip();
        return header;
    }

    private void writeFully(ByteBuffer buffer) throws IOException {
        while (buffer.hasRemaining()) out.write(buffer);
    }
}
