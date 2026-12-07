package app.lesefluss;

/**
 * What the first bytes of a picked .cbr say about it, before libarchive reads
 * a byte more. libarchive would read a split archive's first part and then
 * fail as if it were damaged, so the volume flag is read here to say which.
 */
final class RarHead {

    enum Kind { ZIP, RAR, VOLUME, ENCRYPTED, OTHER }

    static final int BYTES = 64;

    private static final byte[] ZIP_MAGIC = {'P', 'K', 3, 4};
    private static final byte[] RAR4_MAGIC = {'R', 'a', 'r', '!', 0x1a, 0x07, 0x00};
    private static final byte[] RAR5_MAGIC = {'R', 'a', 'r', '!', 0x1a, 0x07, 0x01, 0x00};

    private static final int RAR4_MAIN_HEADER = 0x73;
    private static final int RAR4_VOLUME = 0x0001;
    private static final int RAR4_ENCRYPTED_HEADERS = 0x0080;

    private static final int RAR5_MAIN_HEADER = 1;
    private static final int RAR5_ENCRYPTION_HEADER = 4;
    private static final int RAR5_HAS_EXTRA = 0x0001;
    private static final int RAR5_HAS_DATA = 0x0002;
    private static final int RAR5_VOLUME = 0x0001;

    private RarHead() {}

    static Kind of(byte[] head, int length) {
        if (startsWith(head, length, ZIP_MAGIC)) return Kind.ZIP;
        if (startsWith(head, length, RAR4_MAGIC)) return rar4(head, length);
        if (startsWith(head, length, RAR5_MAGIC)) return rar5(head, length);
        return Kind.OTHER;
    }

    private static boolean startsWith(byte[] head, int length, byte[] magic) {
        if (length < magic.length) return false;
        for (int i = 0; i < magic.length; i++) if (head[i] != magic[i]) return false;
        return true;
    }

    /** The main header follows the marker: CRC (2), type (1), flags (2). */
    private static Kind rar4(byte[] head, int length) {
        int at = RAR4_MAGIC.length;
        if (length < at + 5 || (head[at + 2] & 0xff) != RAR4_MAIN_HEADER) return Kind.RAR;
        int flags = (head[at + 3] & 0xff) | (head[at + 4] & 0xff) << 8;
        if ((flags & RAR4_ENCRYPTED_HEADERS) != 0) return Kind.ENCRYPTED;
        if ((flags & RAR4_VOLUME) != 0) return Kind.VOLUME;
        return Kind.RAR;
    }

    /** CRC32 (4), then vints: size, type, flags, [extra size], [data size], archive flags. */
    private static Kind rar5(byte[] head, int length) {
        Vints in = new Vints(head, length, RAR5_MAGIC.length + 4);
        if (in.next() < 0) return Kind.RAR;
        long type = in.next();
        if (type == RAR5_ENCRYPTION_HEADER) return Kind.ENCRYPTED;
        if (type != RAR5_MAIN_HEADER) return Kind.RAR;
        long flags = in.next();
        if (flags < 0) return Kind.RAR;
        if ((flags & RAR5_HAS_EXTRA) != 0 && in.next() < 0) return Kind.RAR;
        if ((flags & RAR5_HAS_DATA) != 0 && in.next() < 0) return Kind.RAR;
        long archiveFlags = in.next();
        if (archiveFlags >= 0 && (archiveFlags & RAR5_VOLUME) != 0) return Kind.VOLUME;
        return Kind.RAR;
    }

    /** RAR5's variable-length integers, 7 bits a byte; -1 past the head or a vint over 63 bits. */
    private static final class Vints {
        private final byte[] head;
        private final int length;
        private int at;

        Vints(byte[] head, int length, int at) {
            this.head = head;
            this.length = length;
            this.at = at;
        }

        long next() {
            long value = 0;
            for (int shift = 0; shift < 63; shift += 7) {
                if (at >= length) return -1;
                int b = head[at++] & 0xff;
                value |= (long) (b & 0x7f) << shift;
                if ((b & 0x80) == 0) return value;
            }
            return -1;
        }
    }
}
