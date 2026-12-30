package app.lesefluss;

import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.ProviderInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Parcelable;
import android.provider.OpenableColumns;
import android.util.Log;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * Receives Android intents that hand a payload to Lesefluss and forwards them
 * to the JS layer via a "shareReceived" event.
 *
 * Two flavours of payload:
 *   - kind=text: ACTION_SEND with text/* (existing behaviour) — shared URLs or
 *     plain text from another app's share sheet.
 *   - kind=files: ACTION_VIEW (file manager "Open with"), ACTION_SEND with a
 *     file stream or ACTION_SEND_MULTIPLE. Each stream is copied to app cache,
 *     off the main thread, so the JS layer reads it without content://
 *     permission scoping. A file past MAX_FILE_BYTES arrives as tooLarge
 *     without a path.
 *
 * Two entry points:
 *   - load(): called by Capacitor once after the WebView is ready. Handles the
 *     case where the app was launched cold via the share sheet.
 *   - handleIntent(Intent): called from MainActivity.onNewIntent when the app
 *     was already running and receives a new intent.
 */
@CapacitorPlugin(name = "ShareIntent")
public class ShareIntentPlugin extends Plugin {

    private static final String TAG = "ShareIntentPlugin";

    /** The largest page file the app imports (PAGE_FILE_CAPS.cbz); the JS import applies each format's own cap. */
    static final long MAX_FILE_BYTES = 1536L * 1024 * 1024;
    static final int MAX_FILES = 20;

    // Tracks the last Intent object we forwarded to JS so that load() and
    // onNewIntent() never both process the same logical share. Android can
    // deliver the same Intent reference through both paths (e.g. when the
    // process is recreated with a retained task whose root intent is a share).
    private Intent lastHandledIntent = null;

    @Override
    public void load() {
        clearOldCopies();
        Intent intent = getActivity().getIntent();
        // A cold-start intent arrives before any JS listener is attached.
        // notifyListeners with retain=true caches the event so the listener
        // still fires when it registers.
        handleIntent(intent);
    }

    /**
     * Process an incoming intent. Safe to call with any Intent; only
     * recognised actions/types are forwarded.
     */
    public void handleIntent(Intent intent) {
        if (intent == null || intent == lastHandledIntent) return;
        lastHandledIntent = intent;
        String action = intent.getAction();
        if (action == null) return;

        if (Intent.ACTION_SEND.equals(action)) {
            String type = intent.getType();
            Uri stream = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            // Shared text wins as before; a stream without text is a file, a .txt one included.
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            boolean hasText = text != null && !text.isEmpty();
            if (stream == null || (hasText && "text/plain".equals(type))) {
                handleSharedText(intent);
                return;
            }
            List<Uri> one = new ArrayList<>();
            one.add(stream);
            handleSharedFiles(one, type);
            return;
        }

        if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            // The sender fills the list: a non-Uri element would throw in the copy thread.
            ArrayList<Parcelable> extras = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (extras == null) return;
            List<Uri> streams = new ArrayList<>();
            for (Parcelable extra : extras) streams.add(extra instanceof Uri ? (Uri) extra : null);
            if (!streams.isEmpty()) handleSharedFiles(streams, intent.getType());
            return;
        }

        if (Intent.ACTION_VIEW.equals(action)) {
            Uri data = intent.getData();
            // https App Links arrive as ACTION_VIEW too; Capacitor's appUrlOpen
            // handles those, so only file-shaped URIs are imports.
            if (data != null && isFileUri(data)) {
                List<Uri> one = new ArrayList<>();
                one.add(data);
                handleSharedFiles(one, intent.getType());
            }
        }
    }

    private static boolean isFileUri(Uri uri) {
        String scheme = uri.getScheme();
        return "file".equals(scheme) || "content".equals(scheme);
    }

    /**
     * Another app may name a URI only this app can read: our own files, or a
     * provider of ours that would open with our permissions. Neither is a share.
     */
    private boolean isOwnUri(Uri uri) {
        try {
            if ("file".equals(uri.getScheme())) {
                String path = uri.getPath();
                if (path == null) return true;
                String canonical = new File(path).getCanonicalPath();
                String own = new File(getContext().getApplicationInfo().dataDir).getCanonicalPath();
                return canonical.startsWith(own + File.separator)
                        || canonical.startsWith("/data/data/")
                        || canonical.startsWith("/data/user/");
            }
            String authority = uri.getAuthority();
            if (authority == null) return true;
            ProviderInfo provider = getContext().getPackageManager().resolveContentProvider(authority, 0);
            return provider != null && getContext().getPackageName().equals(provider.packageName);
        } catch (Exception e) {
            Log.w(TAG, "could not check " + uri, e);
            return true;
        }
    }

    private void handleSharedText(Intent intent) {
        String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        if (text == null || text.isEmpty()) return;

        JSObject data = new JSObject();
        data.put("kind", "text");
        data.put("text", text);

        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        if (subject != null) data.put("subject", subject);

        notifyListeners("shareReceived", data, true);
    }

    private void handleSharedFiles(List<Uri> uris, String declaredMime) {
        // A large comic takes seconds to copy; on the main thread that is an ANR.
        new Thread(() -> {
            try {
                copyAndNotify(uris, declaredMime);
            } catch (RuntimeException e) {
                Log.w(TAG, "shared files not copied", e);
            }
        }, "share-intent-copy").start();
    }

    private void copyAndNotify(List<Uri> uris, String declaredMime) {
        JSArray files = new JSArray();
        int skipped = Math.max(0, uris.size() - MAX_FILES);
        for (Uri uri : uris.subList(0, Math.min(uris.size(), MAX_FILES))) {
            if (uri == null || !isFileUri(uri) || isOwnUri(uri)) {
                skipped++;
                continue;
            }
            JSObject file = copySharedFile(uri, uris.size() == 1 ? declaredMime : null);
            if (file == null) skipped++;
            else files.put(file);
        }
        if (files.length() == 0 && skipped == 0) return;
        JSObject data = new JSObject();
        data.put("kind", "files");
        data.put("files", files);
        data.put("skipped", skipped);
        notifyListeners("shareReceived", data, true);
    }

    /** Copies a dead process left behind; nothing in this process holds them yet. */
    private void clearOldCopies() {
        File[] old = new File(getContext().getCacheDir(), "share-intent").listFiles();
        if (old == null) return;
        for (File file : old) {
            if (!file.delete()) Log.w(TAG, "could not delete " + file);
        }
    }

    /** The cache copy's description, or null when the stream cannot be read. */
    private JSObject copySharedFile(Uri uri, String declaredMime) {
        ContentResolver resolver = getContext().getContentResolver();
        String mimeType = declaredMime == null || declaredMime.endsWith("/*") ? null : declaredMime;
        if (mimeType == null) mimeType = resolver.getType(uri);

        String displayName = queryDisplayName(resolver, uri);
        String extension = pickExtension(displayName, mimeType);
        if (displayName == null) {
            displayName = "shared" + (extension != null ? "." + extension : "");
        }

        JSObject data = new JSObject();
        data.put("fileName", displayName);
        if (mimeType != null) data.put("mimeType", mimeType);
        long size = copyToCache(resolver, uri, extension, data);
        if (size == COPY_FAILED) return null;
        if (size == COPY_TOO_LARGE) {
            data.put("tooLarge", true);
            return data;
        }
        data.put("size", size);
        return data;
    }

    private String queryDisplayName(ContentResolver resolver, Uri uri) {
        if ("file".equals(uri.getScheme())) {
            String path = uri.getLastPathSegment();
            return path;
        }
        try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String name = cursor.getString(idx);
                    if (name != null && !name.isEmpty()) return name;
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "queryDisplayName failed", e);
        }
        return uri.getLastPathSegment();
    }

    private String pickExtension(String displayName, String mimeType) {
        String raw = null;
        if (displayName != null) {
            int dot = displayName.lastIndexOf('.');
            if (dot >= 0 && dot < displayName.length() - 1) {
                raw = displayName.substring(dot + 1);
            }
        }
        if (raw == null && mimeType != null) {
            switch (mimeType) {
                case "application/epub+zip": raw = "epub"; break;
                case "application/pdf": raw = "pdf"; break;
                case "application/vnd.comicbook+zip":
                case "application/x-cbz": raw = "cbz"; break;
                case "text/plain": raw = "txt"; break;
                case "text/markdown": raw = "md"; break;
                case "text/html":
                case "application/xhtml+xml": raw = "html"; break;
                case "application/x-fictionbook+xml":
                case "application/x-fictionbook":
                case "text/fb2+xml": raw = "fb2"; break;
                case "application/x-zip-compressed-fb2": raw = "fbz"; break;
                case "application/vnd.openxmlformats-officedocument.wordprocessingml.document": raw = "docx"; break;
                case "application/x-mobipocket-ebook": raw = "mobi"; break;
                case "application/vnd.amazon.ebook": raw = "azw"; break;
                case "application/vnd.amazon.mobi8-ebook": raw = "azw3"; break;
                default: break;
            }
        }
        if (raw == null) return null;
        // displayName is user-controlled — sanitize so it can't escape the
        // cache dir (e.g. "foo.evil/../bar") or contain illegal characters.
        raw = raw.toLowerCase();
        if (!raw.matches("[a-z0-9]{1,8}")) return null;
        return raw;
    }

    private static final long COPY_FAILED = -1;
    private static final long COPY_TOO_LARGE = -2;

    /** Copies at most MAX_FILE_BYTES; puts the copy's path into `data` and returns its size. */
    private long copyToCache(ContentResolver resolver, Uri uri, String extension, JSObject data) {
        File dir = new File(getContext().getCacheDir(), "share-intent");
        if (!dir.exists() && !dir.mkdirs()) {
            Log.w(TAG, "could not create cache dir");
            return COPY_FAILED;
        }
        String suffix = extension != null ? "." + extension : "";
        File out = new File(dir, UUID.randomUUID().toString() + suffix);

        long total = 0;
        boolean keep = false;
        try (InputStream in = resolver.openInputStream(uri);
             OutputStream os = new FileOutputStream(out)) {
            if (in == null) return COPY_FAILED;
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) {
                total += n;
                if (total > MAX_FILE_BYTES) return COPY_TOO_LARGE;
                os.write(buf, 0, n);
            }
            os.flush();
            keep = true;
            data.put("path", out.getAbsolutePath());
            return total;
        } catch (Exception e) {
            Log.w(TAG, "copyToCache failed for " + uri, e);
            return COPY_FAILED;
        } finally {
            if (!keep && out.exists() && !out.delete()) Log.w(TAG, "could not delete " + out);
        }
    }
}
