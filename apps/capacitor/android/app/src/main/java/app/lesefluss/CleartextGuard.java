package app.lesefluss;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The base network config permits cleartext so a user's own http server can be
 * reached at all; this is what keeps every other request on https.
 */
final class CleartextGuard {

    private static final Pattern SCHEME = Pattern.compile("^\\s*([a-zA-Z][a-zA-Z0-9+.-]*):");

    private CleartextGuard() {}

    static boolean isHttps(String url) {
        return "https".equals(schemeOf(url));
    }

    static boolean isPlainHttp(String url) {
        return "http".equals(schemeOf(url));
    }

    /** https always, plain http only to the host whose warning the user confirmed; never credentials in the address. */
    static boolean connectorMaySend(String url, String plainHttpHost) {
        URI uri = parse(url);
        if (uri == null || uri.getHost() == null || uri.getRawUserInfo() != null) return false;
        String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
        if (scheme.equals("https")) return true;
        return scheme.equals("http") && plainHttpHost != null && uri.getHost().equalsIgnoreCase(plainHttpHost);
    }

    /** The host of a plain-http address without credentials, or null when it is not one. */
    static String confirmableHost(String address) {
        URI uri = parse(address);
        if (uri == null || uri.getHost() == null || uri.getRawUserInfo() != null) return null;
        if (!"http".equalsIgnoreCase(uri.getScheme())) return null;
        return uri.getHost().toLowerCase(Locale.ROOT);
    }

    /** The main WebView loads plain http only from the host the app itself is served from. */
    static boolean mainWebViewRefuses(String url, String host, String... ownHosts) {
        if (!isPlainHttp(url)) return false;
        if (host == null) return true;
        for (String own : ownHosts) {
            if (own != null && host.equalsIgnoreCase(own)) return false;
        }
        return true;
    }

    // Not java.net.URI: WebView hands over addresses it would refuse (a bare | or space in the query).
    private static String schemeOf(String url) {
        if (url == null) return null;
        Matcher m = SCHEME.matcher(url);
        return m.find() ? m.group(1).toLowerCase(Locale.ROOT) : null;
    }

    private static URI parse(String url) {
        if (url == null) return null;
        try {
            URI uri = new URI(url);
            return uri.getScheme() == null ? null : uri;
        } catch (URISyntaxException e) {
            return null;
        }
    }
}
