package app.lesefluss;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Map;

/**
 * A last-resort copy of each book's newest unsaved word, committed to disk at once:
 * the WebView's localStorage flushes lazily and is lost with a killed process. The
 * app's database stays the position; the app reads this copy back only into its
 * pending-position check, which takes it when it is newer than the book's row.
 */
final class PositionMirror {

    private static final String PREFS = "lesefluss_position_mirror";

    private PositionMirror() {}

    /** Keeps the entry read last: a call that arrives late with an older reading is dropped. */
    static synchronized void put(Context context, String bookId, int word, long at, int rev, Long stamp) {
        if (bookId == null || bookId.isEmpty() || word < 0) return;
        SharedPreferences prefs = prefs(context);
        JSONObject current = parse(prefs.getString(bookId, null));
        if (current != null && current.optLong("at", 0) > at) return;
        JSONObject entry = new JSONObject();
        try {
            entry.put("word", word);
            entry.put("at", at);
            entry.put("rev", rev);
            if (stamp != null) entry.put("stamp", stamp.longValue());
        } catch (JSONException e) {
            return;
        }
        prefs.edit().putString(bookId, entry.toString()).commit();
    }

    /** Drops the entry once a save read at `atMost` or later has landed in the database. */
    static synchronized void clear(Context context, String bookId, long atMost) {
        SharedPreferences prefs = prefs(context);
        JSONObject current = parse(prefs.getString(bookId, null));
        if (current == null || current.optLong("at", 0) <= atMost) {
            prefs.edit().remove(bookId).commit();
        }
    }

    static synchronized JSONObject all(Context context) {
        JSONObject result = new JSONObject();
        for (Map.Entry<String, ?> item : prefs(context).getAll().entrySet()) {
            JSONObject entry = item.getValue() instanceof String ? parse((String) item.getValue()) : null;
            if (entry == null) continue;
            try {
                result.put(item.getKey(), entry);
            } catch (JSONException ignored) {
                // A key JSON cannot hold is no book id.
            }
        }
        return result;
    }

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static JSONObject parse(String raw) {
        if (raw == null) return null;
        try {
            return new JSONObject(raw);
        } catch (JSONException e) {
            return null;
        }
    }
}
