package app.lesefluss;

import android.app.Application;
import android.content.Context;
import android.content.pm.ApplicationInfo;
import com.getcapacitor.CapConfig;

public class LeseflussApplication extends Application {

    // Here and not in MainActivity: a push or a service can start the process without it. Before
    // onCreate, because ContentProviders start in between.
    @Override
    protected void attachBaseContext(Context base) {
        super.attachBaseContext(base);
        boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        String serverUrl = debuggable ? CapConfig.loadDefault(this).getServerUrl() : null;
        if (!skipsPlainHttpGuard(debuggable, serverUrl)) PlainHttpGuard.install();
    }

    // `pnpm live` points server.url at the dev machine over http, and the Bridge fetches that
    // page through HttpURLConnection to inject native-bridge.js.
    static boolean skipsPlainHttpGuard(boolean debuggable, String serverUrl) {
        return debuggable && serverUrl != null && serverUrl.startsWith("http://");
    }
}
