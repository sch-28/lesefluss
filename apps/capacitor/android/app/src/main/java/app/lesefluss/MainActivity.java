package app.lesefluss;

import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.os.Process;
import android.os.SystemClock;
import android.util.Log;
import android.view.KeyEvent;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;

import androidx.core.view.WindowCompat;
import androidx.lifecycle.Lifecycle;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    private static final String TAG = "Lesefluss";
    private static final long RESTART_LOOP_WINDOW_MS = 30_000;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ShareIntentPlugin.class);
        registerPlugin(NativeHttpPlugin.class);
        registerPlugin(BookScannerPlugin.class);
        registerPlugin(DeviceInfoPlugin.class);
        registerPlugin(TranslateAppPlugin.class);
        registerPlugin(SystemColorsPlugin.class);
        registerPlugin(TtsPlugin.class);
        registerPlugin(VolumeKeysPlugin.class);
        registerPlugin(NoisyAudioPlugin.class);
        registerPlugin(PositionMirrorPlugin.class);
        registerPlugin(SelectionMenuPlugin.class);
        registerPlugin(OriginalImportPlugin.class);
        registerPlugin(RendererRecoveryPlugin.class);
        registerPlugin(ReaderWindowPlugin.class);
        registerPlugin(AuthTabPlugin.class);
        registerPlugin(SecureStorePlugin.class);
        registerPlugin(ConnectorHttpPlugin.class);
        registerPlugin(DisabledCapacitorHttp.class);
        PairIntent.restoreFragment(getIntent());
        super.onCreate(savedInstanceState);
        // Edge-to-edge on Android 14 and below too (15+ enforces it). Not
        // EdgeToEdge.enable or the status-bar plugin: both call the bar colour
        // setters Play flags as deprecated; the bars stay transparent via styles.xml.
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getBridge().getWebView().setWebViewClient(new ImageProxyWebViewClient(getBridge()));
        // Low-RAM devices lose the WebView renderer under memory pressure, and
        // unhandled that crashes the app. Recreating the activity leaked the dead
        // WebView, so the process restarts instead.
        getBridge().addWebViewListener(new WebViewListener() {
            // A reload drops the page's count of mounted readers without a call to show the menu again.
            @Override
            public void onPageStarted(WebView webView) {
                ReaderWebView.setSelectionMenuHidden(false);
            }

            @Override
            public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
                Log.w(TAG, "WebView renderer gone (crashed: " + detail.didCrash() + ")");
                RendererRecovery.mark(MainActivity.this, detail.didCrash(), webView.getUrl());
                // Not in front (a picker, camera or sign-in tab of ours is on top, or the
                // app is in the background): relaunching would tear that down or pop the
                // app forward. Dying quietly lets Android start us fresh on return.
                if (!getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED)) {
                    stopReadAloud();
                    Process.killProcess(Process.myPid());
                    return true;
                }
                stopReadAloud();
                restartProcess();
                return true;
            }
        });
    }

    /**
     * The voice cannot outlive the WebView: a new one would not know about it, so
     * nothing would save its position or feed it text. Ending it here releases the
     * engine, media session and notification instead of leaving them to process death.
     */
    private void stopReadAloud() {
        TtsPlayer player = TtsPlayer.peek();
        if (player == null) return;
        try {
            player.shutdown();
        } catch (RuntimeException e) {
            Log.w(TAG, "Read-aloud did not shut down", e);
        }
    }

    private void restartProcess() {
        // A renderer that dies again right after a restart would otherwise
        // restart the app forever; the second death closes it instead.
        SharedPreferences prefs = getSharedPreferences("renderer_recovery", MODE_PRIVATE);
        long now = SystemClock.elapsedRealtime();
        long last = prefs.getLong("last_restart", Long.MIN_VALUE);
        boolean isRepeat = last != Long.MIN_VALUE && last <= now && now - last < RESTART_LOOP_WINDOW_MS;
        // commit, not apply: the process dies before an async write would land.
        prefs.edit().putLong("last_restart", now).commit();
        if (isRepeat) {
            Log.w(TAG, "WebView renderer died again within " + RESTART_LOOP_WINDOW_MS + " ms, closing");
            // Reopening the same book on the next launch could bring the same death back.
            RendererRecovery.clear(this);
        } else {
            Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
            if (launch != null) {
                launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
                startActivity(launch);
            }
        }
        finishAffinity();
        Process.killProcess(Process.myPid());
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        PluginHandle handle = getBridge() == null ? null : getBridge().getPlugin("VolumeKeys");
        if (handle != null && handle.getInstance() instanceof VolumeKeysPlugin) {
            if (((VolumeKeysPlugin) handle.getInstance()).handleKey(event)) return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        PairIntent.restoreFragment(intent);
        super.onNewIntent(intent);
        setIntent(intent);

        PluginHandle handle = getBridge().getPlugin("ShareIntent");
        if (handle == null) return;
        Object instance = handle.getInstance();
        if (instance instanceof ShareIntentPlugin) {
            ((ShareIntentPlugin) instance).handleIntent(intent);
        }
    }
}
