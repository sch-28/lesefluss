package app.lesefluss;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipInputStream;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class CbrToCbzTest {

    @Rule public TemporaryFolder temp = new TemporaryFolder();

    private static final CbrToCbz.Limits LIMITS = new CbrToCbz.Limits(100, 1 << 20, 4 << 20, 100);

    /** Entries in memory; `consumed` grows with what was handed out, as an archive's would. */
    private static class FakeEntries implements CbrToCbz.Entries {
        final List<CbrToCbz.Entry> entries = new ArrayList<>();
        final List<byte[]> data = new ArrayList<>();
        final List<String> skipped = new ArrayList<>();
        int at = -1;
        int offset;
        long consumed;
        long consumedPerChunk = -1;

        FakeEntries add(String name, byte[] bytes) {
            return add(new CbrToCbz.Entry(name, true, false), bytes);
        }

        FakeEntries add(CbrToCbz.Entry entry, byte[] bytes) {
            entries.add(entry);
            data.add(bytes);
            return this;
        }

        @Override
        public CbrToCbz.Entry next() {
            at++;
            offset = 0;
            return at < entries.size() ? entries.get(at) : null;
        }

        @Override
        public int read(byte[] buffer) {
            byte[] bytes = data.get(at);
            if (offset >= bytes.length) return -1;
            int n = Math.min(buffer.length, Math.min(bytes.length - offset, 64 * 1024));
            System.arraycopy(bytes, offset, buffer, 0, n);
            offset += n;
            consumed += consumedPerChunk >= 0 ? consumedPerChunk : n;
            return n;
        }

        @Override
        public void skip() {
            skipped.add(entries.get(at).name);
        }

        @Override
        public long consumed() {
            return consumed;
        }
    }

    private static byte[] bytes(int length, int seed) {
        byte[] out = new byte[length];
        for (int i = 0; i < length; i++) out[i] = (byte) (i * 31 + seed);
        return out;
    }

    private File convert(FakeEntries in, CbrToCbz.Limits limits, boolean[] cancelled, int[] pages) throws Exception {
        File out = temp.newFile();
        try (FileOutputStream stream = new FileOutputStream(out); FileChannel channel = stream.getChannel()) {
            int n = CbrToCbz.convert(in, new StoredZipWriter(channel), limits, CbrToCbz::isKept,
                    () -> cancelled != null && cancelled[0], consumed -> {});
            if (pages != null) pages[0] = n;
        }
        return out;
    }

    private static String refusal(ThrowingRunnable run) throws Exception {
        try {
            run.run();
        } catch (CbrToCbz.Refused e) {
            return e.code;
        }
        fail("expected a refusal");
        return null;
    }

    private interface ThrowingRunnable {
        void run() throws Exception;
    }

    private static byte[] readAll(InputStream in) throws IOException {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        for (int n; (n = in.read(buffer)) != -1; ) out.write(buffer, 0, n);
        return out.toByteArray();
    }

    @Test
    public void writesPagesAndComicInfoIntoAStoredZipAnyReaderOpens() throws Exception {
        byte[] page1 = bytes(200_000, 1);
        byte[] page2 = bytes(10, 2);
        byte[] info = "<ComicInfo/>".getBytes(StandardCharsets.UTF_8);
        FakeEntries in = new FakeEntries()
                .add("Vol 1\\002.jpg", page2)
                .add("Vol 1\\001.JPG", page1)
                .add("ComicInfo.xml", info)
                .add("notes.txt", bytes(5, 3))
                .add(new CbrToCbz.Entry("Vol 1", false, false), new byte[0]);
        int[] pages = {0};
        File out = convert(in, LIMITS, null, pages);

        assertEquals(2, pages[0]);
        assertEquals(Arrays.asList("notes.txt", "Vol 1"), in.skipped);
        try (ZipFile zip = new ZipFile(out)) {
            List<String> names = new ArrayList<>();
            for (ZipEntry entry : Collections.list(zip.entries())) {
                names.add(entry.getName());
                assertEquals(ZipEntry.STORED, entry.getMethod());
            }
            assertEquals(Arrays.asList("Vol 1/002.jpg", "Vol 1/001.JPG", "ComicInfo.xml"), names);
            assertArrayEquals(page1, readAll(zip.getInputStream(zip.getEntry("Vol 1/001.JPG"))));
            assertArrayEquals(info, readAll(zip.getInputStream(zip.getEntry("ComicInfo.xml"))));
        }
        // Local headers carry the real sizes, so a streaming reader opens it too.
        try (ZipInputStream stream = new ZipInputStream(new java.io.FileInputStream(out))) {
            assertEquals("Vol 1/002.jpg", stream.getNextEntry().getName());
            assertArrayEquals(page2, readAll(stream));
        }
    }

    @Test
    public void dropsNamesThatAreNotPlainRelativePaths() throws Exception {
        FakeEntries in = new FakeEntries()
                .add("../../evil.png", bytes(3, 1))
                .add("/abs.png", bytes(3, 2))
                .add("a/./b.png", bytes(3, 3))
                .add("a//b.png", bytes(3, 4))
                .add("C:\\x.png", bytes(3, 5))
                .add("ok/1.png", bytes(3, 6));
        int[] pages = {0};
        File out = convert(in, LIMITS, null, pages);
        assertEquals(1, pages[0]);
        assertEquals(Arrays.asList("../../evil.png", "/abs.png", "a/./b.png", "a//b.png", "C:\\x.png"), in.skipped);
        try (ZipFile zip = new ZipFile(out)) {
            assertEquals(1, zip.size());
            assertTrue(zip.getEntry("ok/1.png") != null);
        }
        assertEquals(1, temp.getRoot().listFiles().length);
    }

    @Test
    public void countsNoPagesWhenThereAreOnlyOtherFiles() throws Exception {
        int[] pages = {-1};
        convert(new FakeEntries().add("ComicInfo.xml", bytes(3, 1)).add("readme.txt", bytes(3, 2)), LIMITS, null, pages);
        assertEquals(0, pages[0]);
    }

    @Test
    public void refusesAnEncryptedEntry() throws Exception {
        FakeEntries in = new FakeEntries().add(new CbrToCbz.Entry("1.jpg", true, true), bytes(3, 1));
        assertEquals("COMIC_ENCRYPTED", refusal(() -> convert(in, LIMITS, null, null)));
    }

    @Test
    public void refusesPastTheEntryCountSkippedEntriesIncluded() throws Exception {
        FakeEntries in = new FakeEntries();
        for (int i = 0; i < 101; i++) in.add("x" + i + ".txt", new byte[0]);
        assertEquals("IMPORT_TOO_LARGE", refusal(() -> convert(in, LIMITS, null, null)));
    }

    @Test
    public void refusesAnEntryPastItsLimitWhileWriting() throws Exception {
        FakeEntries in = new FakeEntries().add("big.png", bytes((1 << 20) + 1, 1));
        assertEquals("IMPORT_TOO_LARGE", refusal(() -> convert(in, LIMITS, null, null)));
    }

    @Test
    public void refusesPastTheTotalLimit() throws Exception {
        FakeEntries in = new FakeEntries();
        for (int i = 0; i < 5; i++) in.add(i + ".png", bytes(1 << 20, i));
        assertEquals("IMPORT_TOO_LARGE", refusal(() -> convert(in, LIMITS, null, null)));
    }

    @Test
    public void refusesWhatInflatesPastTheRatio() throws Exception {
        FakeEntries in = new FakeEntries();
        in.consumedPerChunk = 1;
        for (int i = 0; i < 3; i++) in.add(i + ".png", bytes(1 << 20, i));
        CbrToCbz.Limits limits = new CbrToCbz.Limits(100, 2 << 20, 64 << 20, 2);
        assertEquals("IMPORT_TOO_LARGE", refusal(() -> convert(in, limits, null, null)));
    }

    @Test
    public void stopsWhenCancelled() throws Exception {
        boolean[] cancelled = {false};
        FakeEntries in = new FakeEntries() {
            @Override
            public int read(byte[] buffer) {
                cancelled[0] = true;
                return super.read(buffer);
            }
        };
        in.add("1.png", bytes(10, 1));
        assertEquals("CANCELLED", refusal(() -> convert(in, LIMITS, cancelled, null)));
    }
}
