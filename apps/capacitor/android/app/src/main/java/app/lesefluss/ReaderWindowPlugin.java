package app.lesefluss;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.view.Window;
import android.view.WindowManager;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * What the reader asks of the window while a book is open: its own brightness,
 * an orientation and hidden system bars. Each call states the whole value, so
 * leaving the reader is the same calls with the defaults.
 */
@CapacitorPlugin(name = "ReaderWindow")
public class ReaderWindowPlugin extends Plugin {

    private static final float SYSTEM_BRIGHTNESS = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;

    private float brightness = SYSTEM_BRIGHTNESS;
    private boolean immersive = false;

    /** `value` 0..1, or below 0 for the system brightness. */
    @PluginMethod
    public void setBrightness(PluginCall call) {
        Double value = call.getDouble("value", -1.0);
        float next = value == null || value < 0 ? SYSTEM_BRIGHTNESS : (float) Math.max(0.01, Math.min(1.0, value));
        getBridge().executeOnMainThread(() -> {
            brightness = next;
            applyBrightness(next);
            call.resolve();
        });
    }

    @PluginMethod
    public void setOrientation(PluginCall call) {
        String orientation = call.getString("orientation", "auto");
        int requested;
        if ("portrait".equals(orientation)) requested = ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT;
        else if ("landscape".equals(orientation)) requested = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE;
        else requested = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
        getBridge().executeOnMainThread(() -> {
            Activity activity = getActivity();
            if (activity != null) activity.setRequestedOrientation(requested);
            call.resolve();
        });
    }

    /** Hidden bars come back for a moment on an edge swipe and hide again on their own. */
    @PluginMethod
    public void setImmersive(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        getBridge().executeOnMainThread(() -> {
            immersive = on;
            applyImmersive(on);
            call.resolve();
        });
    }

    private void applyImmersive(boolean on) {
        Activity activity = getActivity();
        if (activity == null) return;
        Window window = activity.getWindow();
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
        if (on) {
            controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            controller.hide(WindowInsetsCompat.Type.systemBars());
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars());
        }
    }

    // The window keeps its override while paused; the reader's brightness is
    // given back as the app leaves the screen and taken again on return.
    @Override
    protected void handleOnPause() {
        applyBrightness(SYSTEM_BRIGHTNESS);
    }

    @Override
    protected void handleOnResume() {
        applyBrightness(brightness);
        // Below API 30 the hidden bars are visibility flags Android clears when the window loses focus.
        if (immersive) applyImmersive(true);
    }

    private void applyBrightness(float value) {
        Activity activity = getActivity();
        if (activity == null) return;
        Window window = activity.getWindow();
        WindowManager.LayoutParams params = window.getAttributes();
        if (params.screenBrightness == value) return;
        params.screenBrightness = value;
        window.setAttributes(params);
    }
}
