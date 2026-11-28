package app.lesefluss;

import android.content.Intent;
import android.net.Uri;

import androidx.activity.result.ActivityResultLauncher;
import androidx.browser.auth.AuthTabIntent;
import androidx.browser.customtabs.CustomTabsClient;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Sign-in in an Auth Tab (androidx.browser 1.9) that returns through an https
 * redirect (LESE-272). The browser hands the redirect to this activity only after
 * it verified through assetlinks.json that the app owns the host, so the result
 * cannot be caught by another app, and a same-host redirect cannot get stuck in
 * the tab as it can in a Custom Tab.
 */
@CapacitorPlugin(name = "AuthTab")
public class AuthTabPlugin extends Plugin {

    private ActivityResultLauncher<Intent> launcher;

    @Override
    public void load() {
        // Registered while the activity is being created, as the result API requires;
        // a result for a tab opened before the process died arrives here too.
        launcher = AuthTabIntent.registerActivityResultLauncher(getActivity(), this::onResult);
    }

    @PluginMethod
    public void open(PluginCall call) {
        String url = call.getString("url");
        String redirectHost = call.getString("redirectHost");
        String redirectPath = call.getString("redirectPath");
        if (url == null || !url.startsWith("https://") || redirectHost == null || redirectPath == null) {
            call.reject("url, redirectHost and redirectPath are required");
            return;
        }
        String browser = CustomTabsClient.getPackageName(getContext(), null);
        JSObject result = new JSObject();
        if (browser == null || !CustomTabsClient.isAuthTabSupported(getContext(), browser)) {
            result.put("opened", false);
            call.resolve(result);
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                AuthTabIntent tab = new AuthTabIntent.Builder().build();
                tab.intent.setPackage(browser);
                tab.launch(launcher, Uri.parse(url), redirectHost, redirectPath);
                result.put("opened", true);
            } catch (RuntimeException e) {
                // The browser went away since the check (disabled, uninstalled): the caller falls back.
                result.put("opened", false);
            }
            call.resolve(result);
        });
    }

    private void onResult(AuthTabIntent.AuthResult authResult) {
        JSObject result = new JSObject();
        switch (authResult.resultCode) {
            case AuthTabIntent.RESULT_OK:
                result.put("status", "ok");
                if (authResult.resultUri != null) result.put("url", authResult.resultUri.toString());
                break;
            case AuthTabIntent.RESULT_CANCELED:
                result.put("status", "canceled");
                break;
            case AuthTabIntent.RESULT_VERIFICATION_FAILED:
            case AuthTabIntent.RESULT_VERIFICATION_TIMED_OUT:
                result.put("status", "verification-failed");
                break;
            default:
                result.put("status", "unknown");
        }
        notifyListeners("result", result, true);
    }
}
