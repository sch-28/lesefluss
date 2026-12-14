package app.lesefluss;

import java.io.File;
import java.io.IOException;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

import okhttp3.HttpUrl;

/**
 * What a connector write may carry (LESE-397.1). The JS side builds and signs
 * the request for the connection's own bucket and folder; this is the native
 * floor beneath it: the S3 write ops' query names, methods and body shapes,
 * and a body file only from the app's own storage.
 */
final class ConnectorWriteGuard {

    enum Body { NONE, EMPTY, TEXT, INLINE, FILE }

    static final long MAX_WRITE_BYTES = 64L * 1024 * 1024;
    static final int MAX_INLINE_BASE64_CHARS = 64 * 1024;
    static final long MAX_TEXT_CHARS = 2L * 1024 * 1024;

    private static final Set<String> QUERY_NAMES =
            new HashSet<>(Arrays.asList("uploads", "uploadId", "partNumber"));

    private ConnectorWriteGuard() {}

    static boolean queryAllowed(String url) {
        HttpUrl parsed = url == null ? null : HttpUrl.parse(url);
        if (parsed == null || parsed.fragment() != null) return false;
        Set<String> names = parsed.queryParameterNames();
        if (names.size() != parsed.querySize()) return false;
        for (String name : names) if (!QUERY_NAMES.contains(name)) return false;
        return true;
    }

    /**
     * A PUT carries a file range or a few inline bytes (the write test), a POST
     * its op's text or nothing, a DELETE nothing. Throws for anything else, so
     * it is never sent. A negative offset or length means none was given.
     */
    static Body bodyOf(String method, String text, String base64, String path, long offset, long length)
            throws IOException {
        if ("DELETE".equals(method) && text == null && base64 == null && path == null) return Body.NONE;
        if ("POST".equals(method) && base64 == null && path == null) {
            if (text == null) return Body.EMPTY;
            if (text.length() > MAX_TEXT_CHARS) throw new IOException();
            return Body.TEXT;
        }
        if (!"PUT".equals(method) || text != null) throw new IOException();
        if (base64 != null) {
            if (path != null || base64.length() > MAX_INLINE_BASE64_CHARS) throw new IOException();
            return Body.INLINE;
        }
        if (path == null || offset < 0 || length < 0 || length > MAX_WRITE_BYTES) throw new IOException();
        return Body.FILE;
    }

    /** The canonical file, only when it lies inside one of the roots and holds the whole range. */
    static File fileInside(String path, long offset, long length, File... roots) throws IOException {
        File file = new File(path).getCanonicalFile();
        boolean inside = false;
        for (File root : roots) {
            if (file.getPath().startsWith(root.getCanonicalPath() + File.separator)) inside = true;
        }
        if (!inside || !file.isFile() || offset + length > file.length()) throw new IOException();
        return file;
    }
}
