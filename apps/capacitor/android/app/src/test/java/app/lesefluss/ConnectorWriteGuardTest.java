package app.lesefluss;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;

import org.junit.Test;

public class ConnectorWriteGuardTest {
    private static final String BASE = "https://s3.example.com/bucket/books/a.epub";

    @Test
    public void allowsOnlyTheS3WriteOpsQueryNames() {
        assertTrue(ConnectorWriteGuard.queryAllowed(BASE));
        assertTrue(ConnectorWriteGuard.queryAllowed(BASE + "?uploads="));
        assertTrue(ConnectorWriteGuard.queryAllowed(BASE + "?partNumber=1&uploadId=abc"));
        assertFalse(ConnectorWriteGuard.queryAllowed(BASE + "?acl="));
        assertFalse(ConnectorWriteGuard.queryAllowed(BASE + "?uploadId=a&uploadId=b"));
        assertFalse(ConnectorWriteGuard.queryAllowed(BASE + "#x"));
        assertFalse(ConnectorWriteGuard.queryAllowed("not a url"));
        assertFalse(ConnectorWriteGuard.queryAllowed(null));
    }

    @Test
    public void allowsEachMethodOnlyItsOwnBody() throws IOException {
        assertEquals(ConnectorWriteGuard.Body.NONE, ConnectorWriteGuard.bodyOf("DELETE", null, null, null, -1, -1));
        assertEquals(ConnectorWriteGuard.Body.EMPTY, ConnectorWriteGuard.bodyOf("POST", null, null, null, -1, -1));
        assertEquals(ConnectorWriteGuard.Body.TEXT, ConnectorWriteGuard.bodyOf("POST", "<x/>", null, null, -1, -1));
        assertEquals(ConnectorWriteGuard.Body.INLINE, ConnectorWriteGuard.bodyOf("PUT", null, "AAAA", null, -1, -1));
        assertEquals(ConnectorWriteGuard.Body.FILE, ConnectorWriteGuard.bodyOf("PUT", null, null, "/f", 0, 10));

        assertThrows(IOException.class, () -> ConnectorWriteGuard.bodyOf("GET", null, null, null, -1, -1));
        assertThrows(IOException.class, () -> ConnectorWriteGuard.bodyOf("PATCH", "x", null, null, -1, -1));
        assertThrows(IOException.class, () -> ConnectorWriteGuard.bodyOf("DELETE", "x", null, null, -1, -1));
        assertThrows(IOException.class, () -> ConnectorWriteGuard.bodyOf("POST", null, "AAAA", null, -1, -1));
        assertThrows(IOException.class, () -> ConnectorWriteGuard.bodyOf("PUT", null, null, null, -1, -1));
        assertThrows(IOException.class, () -> ConnectorWriteGuard.bodyOf("PUT", "x", null, null, -1, -1));
        assertThrows(IOException.class, () -> ConnectorWriteGuard.bodyOf("PUT", null, "AAAA", "/f", 0, 1));
        assertThrows(IOException.class, () -> ConnectorWriteGuard.bodyOf("PUT", null, null, "/f", -1, 10));
        assertThrows(IOException.class, () -> ConnectorWriteGuard.bodyOf("PUT", null, null, "/f", 0, -1));
        assertThrows(IOException.class,
                () -> ConnectorWriteGuard.bodyOf("PUT", null, null, "/f", 0, ConnectorWriteGuard.MAX_WRITE_BYTES + 1));
        String tooMuch = new String(new char[ConnectorWriteGuard.MAX_INLINE_BASE64_CHARS + 1]).replace('\0', 'A');
        assertThrows(IOException.class, () -> ConnectorWriteGuard.bodyOf("PUT", null, tooMuch, null, -1, -1));
    }

    @Test
    public void takesABodyFileOnlyFromInsideTheAppsStorageAndOnlyItsWholeRange() throws IOException {
        File root = Files.createTempDirectory("app").toFile();
        File outside = Files.createTempDirectory("other").toFile();
        File book = new File(root, "book.epub");
        Files.write(book.toPath(), new byte[100]);
        File foreign = new File(outside, "secret");
        Files.write(foreign.toPath(), new byte[100]);

        assertEquals(book.getCanonicalFile(), ConnectorWriteGuard.fileInside(book.getPath(), 0, 100, root));
        assertEquals(book.getCanonicalFile(), ConnectorWriteGuard.fileInside(book.getPath(), 90, 10, outside, root));
        assertThrows(IOException.class, () -> ConnectorWriteGuard.fileInside(book.getPath(), 50, 51, root));
        assertThrows(IOException.class, () -> ConnectorWriteGuard.fileInside(foreign.getPath(), 0, 1, root));
        assertThrows(IOException.class,
                () -> ConnectorWriteGuard.fileInside(root.getPath() + "/../" + outside.getName() + "/secret", 0, 1, root));
        assertThrows(IOException.class, () -> ConnectorWriteGuard.fileInside(root.getPath(), 0, 0, root));
        assertThrows(IOException.class, () -> ConnectorWriteGuard.fileInside(root.getPath() + "/missing", 0, 0, root));

        File sibling = new File(root.getPath() + "2");
        sibling.mkdir();
        File beside = new File(sibling, "a");
        Files.write(beside.toPath(), new byte[10]);
        assertThrows(IOException.class, () -> ConnectorWriteGuard.fileInside(beside.getPath(), 0, 1, root));
    }

    // The plugin needs a Capacitor bridge, so its wiring to the guard is pinned by source.
    @Test
    public void pluginWriteGoesThroughTheGuard() throws IOException {
        String src = new String(Files.readAllBytes(
                Paths.get("src/main/java/app/lesefluss/ConnectorHttpPlugin.java")), StandardCharsets.UTF_8);
        int start = src.indexOf("public void write(PluginCall call)");
        int end = src.indexOf("private static final class FileRangeBody");
        assertTrue(start > 0 && end > start);
        String write = src.substring(start, end);
        assertTrue(write.contains("ConnectorWriteGuard.queryAllowed(url)"));
        assertTrue(write.contains("CleartextGuard.connectorMaySend(url"));
        assertTrue(write.contains("ConnectorWriteGuard.bodyOf("));
        assertTrue(write.contains("ConnectorWriteGuard.fileInside("));
        // getLong is null for numbers the bridge parsed as Integer, which refused every file range.
        assertFalse(write.contains("getLong("));
        assertTrue(write.contains("optLong(\"offset\", -1)"));
        assertTrue(write.contains("optLong(\"length\", -1)"));
    }
}
