package app.lesefluss;

import android.content.Context;
import android.net.ConnectivityManager;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Who made this device. The WebView user agent carries only the model, and
 * newer WebViews reduce even that, so the app cannot tell an e-reader from a
 * phone without asking the platform.
 */
@CapacitorPlugin(name = "DeviceInfo")
public class DeviceInfoPlugin extends Plugin {

    @PluginMethod
    public void getInfo(PluginCall call) {
        JSObject result = new JSObject();
        result.put("manufacturer", Build.MANUFACTURER);
        result.put("brand", Build.BRAND);
        result.put("model", Build.MODEL);
        result.put("sdkInt", Build.VERSION.SDK_INT);
        call.resolve(result);
    }

    /** A phone hotspot is Wi-Fi to the app but metered to Android; only Android knows. */
    @PluginMethod
    public void isMetered(PluginCall call) {
        ConnectivityManager manager =
            (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        JSObject result = new JSObject();
        result.put("metered", manager == null || manager.isActiveNetworkMetered());
        call.resolve(result);
    }
}
