package app.lesefluss;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Takes the stock CapacitorHttp plugin's name, which the Bridge registers on its own and
 * which sends to any address. The app does not use it; registered after the core plugins,
 * this one replaces it for direct plugin calls. PlainHttpGuard is what refuses plain http:
 * with plugins.CapacitorHttp.enabled set, GET-like fetches go through WebViewLocalServer's
 * interceptor, which calls the stock HttpRequestHandler without this plugin.
 */
@CapacitorPlugin(name = "CapacitorHttp")
public class DisabledCapacitorHttp extends Plugin {

    @PluginMethod
    public void request(PluginCall call) {
        refuse(call);
    }

    @PluginMethod
    public void get(PluginCall call) {
        refuse(call);
    }

    @PluginMethod
    public void post(PluginCall call) {
        refuse(call);
    }

    @PluginMethod
    public void put(PluginCall call) {
        refuse(call);
    }

    @PluginMethod
    public void patch(PluginCall call) {
        refuse(call);
    }

    @PluginMethod
    public void delete(PluginCall call) {
        refuse(call);
    }

    private static void refuse(PluginCall call) {
        call.reject("CapacitorHttp is disabled", "REFUSED");
    }
}
