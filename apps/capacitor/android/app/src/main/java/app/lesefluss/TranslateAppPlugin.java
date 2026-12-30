package app.lesefluss;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ResolveInfo;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.Arrays;
import java.util.List;

/** Hands a selection to an installed translate app through PROCESS_TEXT; `opened` false lets the page fall back to the web. */
@CapacitorPlugin(name = "TranslateApp")
public class TranslateAppPlugin extends Plugin {

    // Notes, search and dictionary apps take PROCESS_TEXT too; only these translate, in this order.
    private static final List<String> TRANSLATORS = Arrays.asList(
            "com.google.android.apps.translate",
            "com.deepl.mobiletranslator",
            "com.microsoft.translator",
            "ru.yandex.translate",
            "com.naver.labs.translator");

    @PluginMethod
    public void open(PluginCall call) {
        String text = call.getString("text", "");
        Intent intent = new Intent(Intent.ACTION_PROCESS_TEXT)
                .setType("text/plain")
                .putExtra(Intent.EXTRA_PROCESS_TEXT, text)
                .putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true);
        ResolveInfo app = text.isEmpty()
                ? null
                : translator(getContext().getPackageManager().queryIntentActivities(intent, 0));
        boolean opened = false;
        if (app != null) {
            intent.setClassName(app.activityInfo.packageName, app.activityInfo.name);
            try {
                getActivity().startActivity(intent);
                opened = true;
            } catch (ActivityNotFoundException | SecurityException e) {
                opened = false;
            }
        }
        JSObject result = new JSObject();
        result.put("opened", opened);
        call.resolve(result);
    }

    private static ResolveInfo translator(List<ResolveInfo> apps) {
        for (String name : TRANSLATORS) {
            for (ResolveInfo app : apps) {
                if (name.equals(app.activityInfo.packageName)) return app;
            }
        }
        return null;
    }
}
