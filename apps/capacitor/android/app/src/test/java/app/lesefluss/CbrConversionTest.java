package app.lesefluss;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.fail;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.security.MessageDigest;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class CbrConversionTest {

    @Rule public TemporaryFolder temp = new TemporaryFolder();

    private static final CbrToCbz.Limits LIMITS = new CbrToCbz.Limits(100, 1 << 20, 4 << 20, 100);

    private static String sha256(byte[] bytes) throws Exception {
        return OriginalImportPlugin.hex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }

    private String refusal(byte[] source, long maxBytes, boolean cancelled, File part) throws Exception {
        try {
            CbrConversion.run(new ByteArrayInputStream(source), part, maxBytes, LIMITS, () -> cancelled, at -> {});
        } catch (CbrToCbz.Refused e) {
            return e.code;
        }
        fail("expected a refusal");
        return null;
    }

    @Test
    public void copiesAZipNamedCbrAsItIsWithBothHashes() throws Exception {
        byte[] zip = new byte[3000];
        zip[0] = 'P';
        zip[1] = 'K';
        zip[2] = 3;
        zip[3] = 4;
        for (int i = 4; i < zip.length; i++) zip[i] = (byte) i;
        File part = new File(temp.getRoot(), "book.part");
        CbrConversion.Result result = CbrConversion.run(new ByteArrayInputStream(zip), part, 1 << 20, LIMITS,
                () -> false, at -> {});
        assertEquals(sha256(zip), result.sourceSha256);
        assertEquals(sha256(zip), result.sha256);
        assertEquals(zip.length, result.size);
        assertEquals(zip.length, part.length());
    }

    @Test
    public void refusesBeforeLibarchiveAndLeavesNoPart() throws Exception {
        File part = new File(temp.getRoot(), "book.part");
        byte[] volume = {'R', 'a', 'r', '!', 0x1a, 0x07, 0x00, 0, 0, 0x73, 0x01, 0, 13, 0};
        byte[] encrypted = {'R', 'a', 'r', '!', 0x1a, 0x07, 0x00, 0, 0, 0x73, (byte) 0x80, 0, 13, 0};
        byte[] sevenZip = {'7', 'z', (byte) 0xbc, (byte) 0xaf, 0x27, 0x1c};
        assertEquals("CBR_MULTIVOLUME", refusal(volume, 1 << 20, false, part));
        assertFalse(part.exists());
        assertEquals("COMIC_ENCRYPTED", refusal(encrypted, 1 << 20, false, part));
        assertFalse(part.exists());
        assertEquals("COMIC_UNSUPPORTED", refusal(sevenZip, 1 << 20, false, part));
        assertFalse(part.exists());
    }

    @Test
    public void refusesAZipPastTheCapOrWhenCancelledAndLeavesNoPart() throws Exception {
        File part = new File(temp.getRoot(), "book.part");
        byte[] zip = new byte[5000];
        zip[0] = 'P';
        zip[1] = 'K';
        zip[2] = 3;
        zip[3] = 4;
        assertEquals("COMIC_TOO_LARGE", refusal(zip, 4999, false, part));
        assertFalse(part.exists());
        assertEquals("CANCELLED", refusal(zip, 1 << 20, true, part));
        assertFalse(part.exists());
    }
}
