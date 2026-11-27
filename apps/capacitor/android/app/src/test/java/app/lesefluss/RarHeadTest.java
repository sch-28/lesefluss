package app.lesefluss;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class RarHeadTest {

    private static final byte[] RAR4 = {'R', 'a', 'r', '!', 0x1a, 0x07, 0x00};
    private static final byte[] RAR5 = {'R', 'a', 'r', '!', 0x1a, 0x07, 0x01, 0x00};

    private static byte[] concat(byte[]... parts) {
        int length = 0;
        for (byte[] part : parts) length += part.length;
        byte[] out = new byte[length];
        int at = 0;
        for (byte[] part : parts) {
            System.arraycopy(part, 0, out, at, part.length);
            at += part.length;
        }
        return out;
    }

    private static RarHead.Kind of(byte[] head) {
        return RarHead.of(head, head.length);
    }

    /** CRC (2), type 0x73, flags (2), size (2). */
    private static byte[] rar4Main(int flags) {
        return concat(RAR4, new byte[] {0, 0, 0x73, (byte) flags, (byte) (flags >> 8), 13, 0});
    }

    /** CRC32 (4), then vints: size, type, header flags, archive flags. */
    private static byte[] rar5Header(int type, int headerFlags, int... rest) {
        byte[] tail = new byte[3 + rest.length];
        tail[0] = 6;
        tail[1] = (byte) type;
        tail[2] = (byte) headerFlags;
        for (int i = 0; i < rest.length; i++) tail[3 + i] = (byte) rest[i];
        return concat(RAR5, new byte[] {1, 2, 3, 4}, tail);
    }

    @Test
    public void tellsAZipFromARar() {
        assertEquals(RarHead.Kind.ZIP, of(new byte[] {'P', 'K', 3, 4, 0}));
        assertEquals(RarHead.Kind.OTHER, of(new byte[] {'7', 'z', (byte) 0xbc, (byte) 0xaf}));
        assertEquals(RarHead.Kind.OTHER, of(new byte[0]));
        assertEquals(RarHead.Kind.RAR, of(RAR4));
    }

    @Test
    public void readsTheRar4MainHeaderFlags() {
        assertEquals(RarHead.Kind.RAR, of(rar4Main(0)));
        assertEquals(RarHead.Kind.RAR, of(rar4Main(0x0008)));
        assertEquals(RarHead.Kind.VOLUME, of(rar4Main(0x0001)));
        assertEquals(RarHead.Kind.VOLUME, of(rar4Main(0x0101)));
        assertEquals(RarHead.Kind.ENCRYPTED, of(rar4Main(0x0080)));
    }

    @Test
    public void readsTheRar5MainHeaderFlags() {
        assertEquals(RarHead.Kind.RAR, of(rar5Header(1, 0, 0)));
        assertEquals(RarHead.Kind.RAR, of(rar5Header(1, 0, 0x04)));
        assertEquals(RarHead.Kind.VOLUME, of(rar5Header(1, 0, 0x01)));
        assertEquals(RarHead.Kind.VOLUME, of(rar5Header(1, 0x01, 0x05, 0x01)));
        assertEquals(RarHead.Kind.ENCRYPTED, of(rar5Header(4, 0)));
    }

    @Test
    public void leavesATruncatedHeadToLibarchive() {
        byte[] head = rar5Header(1, 0, 0x01);
        assertEquals(RarHead.Kind.RAR, RarHead.of(head, head.length - 1));
        byte[] endless = concat(RAR5, new byte[] {1, 2, 3, 4}, new byte[] {(byte) 0x80, (byte) 0x80});
        assertEquals(RarHead.Kind.RAR, of(endless));
    }
}
