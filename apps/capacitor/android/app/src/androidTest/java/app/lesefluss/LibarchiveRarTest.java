package app.lesefluss;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.fail;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import org.junit.Test;
import org.junit.runner.RunWith;

/** The real libarchive on a device: what RAR variants convert and what each refusal is. */
@RunWith(AndroidJUnit4.class)
public class LibarchiveRarTest {

    private static final CbrToCbz.Limits LIMITS = new CbrToCbz.Limits(10_000, 64L << 20, 1L << 30, 100);

    private static byte[] asset(String name) throws Exception {
        try (InputStream in = InstrumentationRegistry.getInstrumentation().getContext().getAssets()
                .open("libarchive/" + name)) {
            return readAll(in);
        }
    }

    private static byte[] readAll(InputStream in) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        for (int n; (n = in.read(buffer)) != -1; ) out.write(buffer, 0, n);
        return out.toByteArray();
    }

    private static File part() {
        File dir = InstrumentationRegistry.getInstrumentation().getTargetContext().getCacheDir();
        File part = new File(dir, "libarchive-test.part");
        part.delete();
        return part;
    }

    /** Converts keeping every file, so a non-comic fixture still proves its data decodes. */
    private static List<String> convertAll(byte[] rar) throws Exception {
        File part = part();
        try (LibarchiveEntries entries = new LibarchiveEntries(new ByteArrayInputStream(rar), rar.length, () -> false);
                FileOutputStream file = new FileOutputStream(part);
                FileChannel channel = file.getChannel()) {
            entries.open();
            CbrToCbz.convert(entries, new StoredZipWriter(channel), LIMITS, name -> true, () -> false, at -> {});
        }
        List<String> names = new ArrayList<>();
        try (ZipFile zip = new ZipFile(part)) {
            for (ZipEntry entry : Collections.list(zip.entries())) {
                names.add(entry.getName() + ":" + readAll(zip.getInputStream(entry)).length);
            }
        } finally {
            part.delete();
        }
        return names;
    }

    private static String refusal(byte[] source) throws Exception {
        File part = part();
        try {
            CbrConversion.run(new ByteArrayInputStream(source), part, source.length + 1L, LIMITS, () -> false, at -> {});
        } catch (CbrToCbz.Refused e) {
            assertFalse(part.exists());
            return e.code;
        }
        fail("expected a refusal");
        return null;
    }

    private static byte[] vint(long n) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        do {
            int b = (int) (n & 0x7f);
            n >>>= 7;
            out.write(b | (n != 0 ? 0x80 : 0));
        } while (n != 0);
        return out.toByteArray();
    }

    static byte[] cat(byte[]... parts) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (byte[] part : parts) out.write(part, 0, part.length);
        return out.toByteArray();
    }

    private static long crc(byte[] bytes) {
        CRC32 crc = new CRC32();
        crc.update(bytes);
        return crc.getValue();
    }

    private static byte[] le(long value, int bytes) {
        byte[] out = new byte[bytes];
        for (int i = 0; i < bytes; i++) out[i] = (byte) (value >>> (8 * i));
        return out;
    }

    private static byte[] rar5Header(byte[] body) {
        byte[] data = cat(vint(body.length), body);
        return cat(le(crc(data), 4), data);
    }

    /** A stored (method 0), non-solid RAR5 archive, as WinRAR writes one with -m0. */
    static byte[] storedRar5(String[] names, byte[][] files) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] signature = {'R', 'a', 'r', '!', 0x1a, 0x07, 0x01, 0x00};
        out.write(signature, 0, signature.length);
        byte[] main = rar5Header(cat(vint(1), vint(0), vint(0)));
        out.write(main, 0, main.length);
        for (int i = 0; i < names.length; i++) {
            byte[] name = names[i].getBytes(StandardCharsets.UTF_8);
            byte[] data = files[i];
            byte[] header = rar5Header(cat(vint(2), vint(0x0002), vint(data.length), vint(0x0004),
                    vint(data.length), vint(0x20), le(crc(data), 4), vint(0), vint(0), vint(name.length), name));
            out.write(header, 0, header.length);
            out.write(data, 0, data.length);
        }
        byte[] end = rar5Header(cat(vint(5), vint(0), vint(0)));
        out.write(end, 0, end.length);
        return out.toByteArray();
    }

    private static byte[] rar4Block(int type, int flags, byte[] body) {
        int size = 7 + body.length;
        byte[] rest = cat(new byte[] {(byte) type}, le(flags, 2), le(size, 2), body);
        return cat(le(crc(rest) & 0xffff, 2), rest);
    }

    /** A stored (method 0x30) RAR 2.9-format archive. */
    private static byte[] storedRar4(String[] names, byte[][] files) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] signature = {'R', 'a', 'r', '!', 0x1a, 0x07, 0x00};
        out.write(signature, 0, signature.length);
        byte[] main = rar4Block(0x73, 0, new byte[6]);
        out.write(main, 0, main.length);
        for (int i = 0; i < names.length; i++) {
            byte[] name = names[i].getBytes(StandardCharsets.UTF_8);
            byte[] data = files[i];
            byte[] body = cat(le(data.length, 4), le(data.length, 4), new byte[] {2}, le(crc(data), 4),
                    le(0x21L << 16, 4), new byte[] {29, 0x30}, le(name.length, 2), le(0x20, 4), name);
            byte[] block = rar4Block(0x74, 0x8000, body);
            out.write(block, 0, block.length);
            out.write(data, 0, data.length);
        }
        byte[] end = rar4Block(0x7b, 0x4000, new byte[0]);
        out.write(end, 0, end.length);
        return out.toByteArray();
    }

    static byte[] bytes(int length, int seed) {
        byte[] out = new byte[length];
        for (int i = 0; i < length; i++) out[i] = (byte) (i * 31 + seed);
        return out;
    }

    static final String[] COMIC_NAMES = {"Pages\\10.png", "Pages\\2.png", "ComicInfo.xml", "readme.txt",
            "../../escape.png"};
    static final byte[][] COMIC_FILES = {bytes(5000, 1), bytes(300, 2),
            "<ComicInfo><Title>T</Title></ComicInfo>".getBytes(StandardCharsets.UTF_8), bytes(10, 3), bytes(20, 4)};

    static String sha256(byte[] bytes) throws Exception {
        return OriginalImportPlugin.hex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }

    /** With bytes after the end block, which the source hash still covers. */
    private static void assertConvertsComic(byte[] archive) throws Exception {
        byte[] cbr = cat(archive, bytes(100, 9));
        File part = part();
        CbrConversion.Result result = CbrConversion.run(new ByteArrayInputStream(cbr), part, cbr.length, LIMITS,
                () -> false, at -> {});
        assertEquals(sha256(cbr), result.sourceSha256);
        assertEquals(sha256(Files.readAllBytes(part.toPath())), result.sha256);
        try (ZipFile zip = new ZipFile(part)) {
            List<String> names = new ArrayList<>();
            for (ZipEntry entry : Collections.list(zip.entries())) names.add(entry.getName());
            assertEquals(Arrays.asList("Pages/10.png", "Pages/2.png", "ComicInfo.xml"), names);
            assertArrayEquals(COMIC_FILES[0], readAll(zip.getInputStream(zip.getEntry("Pages/10.png"))));
            assertEquals(part.length(), result.size);
        } finally {
            part.delete();
        }
        assertFalse(new File(part.getParentFile().getParentFile(), "escape.png").exists());
    }

    @Test
    public void convertsAStoredRar5Comic() throws Exception {
        assertConvertsComic(storedRar5(COMIC_NAMES, COMIC_FILES));
    }

    @Test
    public void convertsAStoredRar4Comic() throws Exception {
        assertConvertsComic(storedRar4(COMIC_NAMES, COMIC_FILES));
    }

    @Test
    public void decodesCompressedAndSolidRar5() throws Exception {
        assertEquals(Collections.singletonList("test.bin:1200"), convertAll(asset("rar5_compressed.rar")));
        assertEquals(Arrays.asList("test.bin:1200", "test1.bin:4096", "test2.bin:4096", "test3.bin:4096"),
                convertAll(asset("rar5_solid.rar")).subList(0, 4));
    }

    @Test
    public void decodesCompressedRar4AndSkipsLinksAndDirectories() throws Exception {
        assertEquals(Arrays.asList("test.txt:20", "testdir/test.txt:20"), convertAll(asset("rar.rar")));
    }

    @Test
    public void refusesEncryptedAndSplitArchivesAndNoPages() throws Exception {
        assertEquals("COMIC_ENCRYPTED", refusal(asset("rar5_encrypted.rar")));
        assertEquals("COMIC_ENCRYPTED", refusal(asset("rar_encryption_data.rar")));
        assertEquals("COMIC_ENCRYPTED", refusal(asset("rar_encryption_header.rar")));
        assertEquals("CBR_MULTIVOLUME", refusal(asset("rar5_multiarchive.part01.rar")));
        assertEquals("COMIC_NO_PAGES", refusal(asset("rar5_compressed.rar")));
    }

    @Test
    public void refusesADamagedArchive() throws Exception {
        byte[] rar5 = storedRar5(COMIC_NAMES, COMIC_FILES);
        rar5[20] ^= (byte) 0xff;
        assertEquals("COMIC_DAMAGED", refusal(rar5));
        byte[] rar4 = storedRar4(COMIC_NAMES, COMIC_FILES);
        rar4[25] ^= (byte) 0xff;
        assertEquals("COMIC_DAMAGED", refusal(rar4));
        byte[] truncated = Arrays.copyOf(storedRar5(COMIC_NAMES, COMIC_FILES), 2000);
        assertEquals("COMIC_DAMAGED", refusal(truncated));
    }
}
