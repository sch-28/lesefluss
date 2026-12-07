package app.lesefluss;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.util.TypedValue;
import android.view.View;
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
    private Integer pageColor = null;

    @Override
    public void load() {
        getActivity().getWindow().getDecorView().getViewTreeObserver().addOnPreDrawListener(this::dropCutoutPadding);
    }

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
            applyPageColor();
            call.resolve();
        });
    }

    /** `color` as `#rrggbb`: the band beside the page in landscape fullscreen, where a side cutout keeps its padding. */
    @PluginMethod
    public void setPageColor(PluginCall call) {
        int parsed;
        try {
            parsed = Color.parseColor(call.getString("color", ""));
        } catch (IllegalArgumentException e) {
            call.reject("Not a colour");
            return;
        }
        getBridge().executeOnMainThread(() -> {
            pageColor = parsed;
            applyPageColor();
            call.resolve();
        });
    }

    private void applyPageColor() {
        Activity activity = getActivity();
        if (activity == null) return;
        int color = immersive && pageColor != null ? pageColor : windowBackground(activity);
        activity.getWindow().getDecorView().setBackgroundColor(color);
    }

    private static int windowBackground(Activity activity) {
        TypedValue value = new TypedValue();
        activity.getTheme().resolveAttribute(android.R.attr.windowBackground, value, true);
        return value.data;
    }

    private void applyImmersive(boolean on) {
        Activity activity = getActivity();
        if (activity == null) return;
        Window window = activity.getWindow();
        // Below API 35 the default mode letterboxes a window without bars out of the cutout.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams params = window.getAttributes();
            params.layoutInDisplayCutoutMode = on
                ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT;
            window.setAttributes(params);
        }
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
        if (on) {
            controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            controller.hide(WindowInsetsCompat.Type.systemBars());
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars());
        }
    }

    /**
     * Capacitor's SystemBars pads the decor by the cutout as well as the bars (WebView below 140),
     * so hidden bars would leave a band under a top cutout. Immersive takes that padding back
     * before the frame draws and hands the cutout to the page as `--safe-area-inset-top`, which
     * the revealed header pads by. The script is posted after Capacitor's own, which set it to 0.
     * A side cutout in landscape keeps its padding. Showing the bars dispatches new insets and
     * Capacitor pads and sets the variable again.
     */
    private boolean dropCutoutPadding() {
        Activity activity = getActivity();
        if (!immersive || activity == null) return true;
        View decor = activity.getWindow().getDecorView();
        if (decor.getPaddingTop() == 0) return true;
        int cutoutTop = decor.getPaddingTop();
        decor.setPadding(decor.getPaddingLeft(), 0, decor.getPaddingRight(), decor.getPaddingBottom());
        int topCss = (int) (cutoutTop / activity.getResources().getDisplayMetrics().density);
        String script = "document.documentElement.style.setProperty('--safe-area-inset-top','" + topCss + "px')";
        getBridge().executeOnMainThread(() -> getBridge().getWebView().evaluateJavascript(script, null));
        return false;
    }

    /**
     * The activity handles rotation itself, and Capacitor's SystemBars repaints the decor with the
     * window background on the same change; posted, this runs after it.
     */
    @Override
    protected void handleOnConfigurationChanged(Configuration newConfig) {
        super.handleOnConfigurationChanged(newConfig);
        Activity activity = getActivity();
        if (!immersive || activity == null) return;
        activity.getWindow().getDecorView().post(() -> {
            if (!immersive) return;
            applyImmersive(true);
            applyPageColor();
        });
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
        if (immersive) {
            applyImmersive(true);
            applyPageColor();
        }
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
