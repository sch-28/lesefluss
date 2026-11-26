package app.lesefluss;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "RendererRecovery")
public class RendererRecoveryPlugin extends Plugin {

    @PluginMethod
    public void take(PluginCall call) {
        String[] taken = RendererRecovery.take(getContext());
        JSObject result = new JSObject();
        if (taken != null) {
            result.put("reason", taken[0]);
            if (taken[1] != null) result.put("bookId", taken[1]);
        }
        call.resolve(result);
    }
}
