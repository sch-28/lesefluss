package app.lesefluss;

import android.content.Context;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The wallpaper-derived Material You palette (Android 12, API 31, and later).
 * Read on each call: the user can change the wallpaper while the app runs.
 */
@CapacitorPlugin(name = "SystemColors")
public class SystemColorsPlugin extends Plugin {

    @PluginMethod
    public void getColors(PluginCall call) {
        JSObject result = new JSObject();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            call.resolve(result);
            return;
        }
        Context context = getContext();
        JSObject light = new JSObject();
        light.put("background", hex(context, android.R.color.system_neutral1_10));
        light.put("foreground", hex(context, android.R.color.system_neutral1_900));
        light.put("surface", hex(context, android.R.color.system_neutral1_50));
        light.put("accent", hex(context, android.R.color.system_accent1_600));
        JSObject dark = new JSObject();
        dark.put("background", hex(context, android.R.color.system_neutral1_900));
        dark.put("foreground", hex(context, android.R.color.system_neutral1_100));
        dark.put("surface", hex(context, android.R.color.system_neutral1_800));
        dark.put("accent", hex(context, android.R.color.system_accent1_200));
        result.put("light", light);
        result.put("dark", dark);
        call.resolve(result);
    }

    private static String hex(Context context, int id) {
        return String.format("#%06x", context.getColor(id) & 0xFFFFFF);
    }
}
