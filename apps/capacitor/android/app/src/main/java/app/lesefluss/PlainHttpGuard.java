package app.lesefluss;

import java.io.IOException;
import java.net.Proxy;
import java.net.URL;
import java.net.URLConnection;
import java.net.URLStreamHandler;
import java.net.URLStreamHandlerFactory;

/**
 * Refuses plain http for every {@link java.net.HttpURLConnection} in the process: the
 * clients inside Capacitor and its plugins (Filesystem.downloadFile, CapacitorSQLite's
 * download, AssetUtil) never ask {@link CleartextGuard}. The app's own OkHttp clients do
 * not go through URL handlers and guard themselves.
 */
final class PlainHttpGuard {

    private static final URLStreamHandler REFUSING = new URLStreamHandler() {
        @Override
        protected URLConnection openConnection(URL url) throws IOException {
            throw new IOException("Plain http refused: " + url.getHost());
        }

        @Override
        protected URLConnection openConnection(URL url, Proxy proxy) throws IOException {
            return openConnection(url);
        }
    };

    /** null hands every other scheme, https included, to the platform's own handler. */
    static final URLStreamHandlerFactory FACTORY =
            protocol -> "http".equalsIgnoreCase(protocol) ? REFUSING : null;

    private static boolean installed;

    private PlainHttpGuard() {}

    /** Throws if another factory was installed first: the app must not start without the guard. */
    static synchronized void install() {
        if (installed) return;
        URL.setURLStreamHandlerFactory(FACTORY);
        installed = true;
    }
}
