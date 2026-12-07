package app.lesefluss;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;

@CapacitorPlugin(name = "PositionMirror")
public class PositionMirrorPlugin extends Plugin {

    @PluginMethod
    public void put(PluginCall call) {
        String bookId = call.getString("bookId");
        Integer word = call.getInt("word");
        Integer rev = call.getInt("rev");
        // getLong rejects any number small enough to arrive as an Integer from JS.
        long at = call.getData().optLong("at", -1);
        if (bookId == null || word == null || rev == null || at < 0) {
            call.reject("bookId, word, at and rev required");
            return;
        }
        Long stamp = call.getData().has("stamp") ? call.getData().optLong("stamp") : null;
        PositionMirror.put(getContext(), bookId, word, at, rev, stamp);
        call.resolve();
    }

    @PluginMethod
    public void clear(PluginCall call) {
        String bookId = call.getString("bookId");
        if (bookId == null) {
            call.reject("bookId required");
            return;
        }
        PositionMirror.clear(getContext(), bookId, call.getData().optLong("atMost", Long.MAX_VALUE));
        call.resolve();
    }

    @PluginMethod
    public void getAll(PluginCall call) {
        try {
            JSObject result = new JSObject();
            result.put("entries", JSObject.fromJSONObject(PositionMirror.all(getContext())));
            call.resolve(result);
        } catch (JSONException e) {
            call.reject("unreadable mirror", e);
        }
    }
}
