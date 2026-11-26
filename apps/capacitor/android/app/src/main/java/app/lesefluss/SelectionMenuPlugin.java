package app.lesefluss;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "SelectionMenu")
public class SelectionMenuPlugin extends Plugin {

    @PluginMethod
    public void setHidden(PluginCall call) {
        ReaderWebView.setSelectionMenuHidden(Boolean.TRUE.equals(call.getBoolean("hidden", false)));
        call.resolve();
    }
}
