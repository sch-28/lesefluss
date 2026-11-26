package app.lesefluss;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

/**
 * What the next launch needs after the WebView renderer died: why it died and
 * which book the reader showed, so the app can reopen it. Read once, then gone.
 */
final class RendererRecovery {

    private static final String PREFS = "renderer_recovery";
    private static final String REASON = "reopen_reason";
    private static final String BOOK = "reopen_book";
    private static final String READER_PATH = "/tabs/reader/";

    private RendererRecovery() {}

    /** commit, not apply: the process dies right after this. */
    static void mark(Context context, boolean crashed, String url) {
        prefs(context)
                .edit()
                .putString(REASON, crashed ? "crashed" : "killed")
                .putString(BOOK, readerBookId(url))
                .commit();
    }

    static void clear(Context context) {
        prefs(context).edit().remove(REASON).remove(BOOK).commit();
    }

    /** Null when no renderer death is waiting; [reason, bookId or null] otherwise. */
    static synchronized String[] take(Context context) {
        SharedPreferences prefs = prefs(context);
        String reason = prefs.getString(REASON, null);
        if (reason == null) return null;
        String book = prefs.getString(BOOK, null);
        clear(context);
        return new String[] {reason, book};
    }

    static String readerBookId(String url) {
        if (url == null) return null;
        String path = Uri.parse(url).getPath();
        if (path == null || !path.startsWith(READER_PATH)) return null;
        String rest = path.substring(READER_PATH.length());
        int slash = rest.indexOf('/');
        String id = slash < 0 ? rest : rest.substring(0, slash);
        return id.isEmpty() ? null : id;
    }

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
