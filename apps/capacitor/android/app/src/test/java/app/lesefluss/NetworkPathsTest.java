package app.lesefluss;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.IOException;
import java.lang.reflect.Method;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import org.junit.Test;

/**
 * Every plugin the app registers, by the build's own files, against a reviewed list of
 * how it reaches the network. A plugin that is new, or no longer there, fails until
 * someone has looked at its request paths and written down why plain http cannot leave
 * through it (CleartextGuard, PlainHttpGuard, or no request of its own).
 */
public class NetworkPathsTest {

    private static final Map<String, String> REVIEWED = new TreeMap<>();

    static {
        // Registered by the Capacitor Bridge itself.
        REVIEWED.put("core:CapacitorCookies", "cookie jar only");
        REVIEWED.put("core:WebView", "local server path only");
        REVIEWED.put("core:CapacitorHttp", "replaced by DisabledCapacitorHttp");
        REVIEWED.put("core:SystemBars", "no request");
        // From capacitor.build.gradle (npm plugins, loaded from capacitor.plugins.json).
        REVIEWED.put("gradle:capacitor-community-bluetooth-le", "Bluetooth LE only");
        REVIEWED.put("gradle:capacitor-community-sqlite", "getFromHTTPRequest: HttpURLConnection, PlainHttpGuard");
        REVIEWED.put("gradle:capacitor-app", "no request");
        REVIEWED.put("gradle:capacitor-browser", "hands the address to the browser app; the request is the browser's");
        REVIEWED.put("gradle:capacitor-clipboard", "no request");
        REVIEWED.put("gradle:capacitor-filesystem", "downloadFile: HttpURLConnection, PlainHttpGuard");
        REVIEWED.put("gradle:capacitor-haptics", "no request");
        REVIEWED.put("gradle:capacitor-keyboard", "no request");
        REVIEWED.put("gradle:capacitor-local-notifications", "no request code; Capacitor's AssetUtil: PlainHttpGuard");
        REVIEWED.put("gradle:capacitor-network", "connection state only");
        REVIEWED.put("gradle:capacitor-preferences", "no request");
        REVIEWED.put("gradle:capacitor-push-notifications", "no request code; Firebase's image fetch: PlainHttpGuard");
        REVIEWED.put("gradle:capacitor-share", "no request");
        REVIEWED.put("gradle:capacitor-splash-screen", "no request");
        REVIEWED.put("gradle:capawesome-capacitor-file-picker", "content URIs only");
        // The app's own, from MainActivity.
        REVIEWED.put("app:ShareIntentPlugin", "no request");
        REVIEWED.put("app:NativeHttpPlugin", "CleartextGuard.isHttps on OkHttp and its WebViews");
        REVIEWED.put("app:BookScannerPlugin", "no request");
        REVIEWED.put("app:DeviceInfoPlugin", "no request");
        REVIEWED.put("app:TtsPlugin", "no request");
        REVIEWED.put("app:VolumeKeysPlugin", "no request");
        REVIEWED.put("app:PositionMirrorPlugin", "no request");
        REVIEWED.put("app:SelectionMenuPlugin", "no request");
        REVIEWED.put("app:OriginalImportPlugin", "content URIs only");
        REVIEWED.put("app:RendererRecoveryPlugin", "no request");
        REVIEWED.put("app:ReaderWindowPlugin", "no request");
        REVIEWED.put("app:AuthTabPlugin", "https only, opened in the browser");
        REVIEWED.put("app:SecureStorePlugin", "no request");
        REVIEWED.put("app:ConnectorHttpPlugin", "CleartextGuard.connectorMaySend, http only to a host registered through its confirmPlainHttp; write only the S3 ops ConnectorWriteGuard allows");
        REVIEWED.put("app:DisabledCapacitorHttp", "refuses every call");
    }

    private static final Pattern CALL_SITE = Pattern.compile(
            "newCall\\(|newWebSocket\\(|openConnection\\(|openStream\\(|readText\\(|readBytes\\(|\\bloadUrl\\(|postUrl\\("
                    + "|loadData(WithBaseURL)?\\(|setDataSource\\(|DownloadManager|Socket\\(");

    // Call sites per source file, each checked by hand. A new one fails the test until it is
    // reviewed and counted here; swapping one for another in the same file keeps the count and is not caught.
    private static final TreeMap<String, Integer> REVIEWED_CALL_SITES = new TreeMap<>();

    static {
        REVIEWED_CALL_SITES.put("main/java/app/lesefluss/ConnectorHttpPlugin.java", 5);
        REVIEWED_CALL_SITES.put("main/java/app/lesefluss/ImageProxyWebViewClient.java", 1);
        REVIEWED_CALL_SITES.put("main/java/app/lesefluss/NativeHttpPlugin.java", 3);
        REVIEWED_CALL_SITES.put("main/java/app/lesefluss/PlainHttpGuard.java", 3);
    }

    @Test
    public void everyRegisteredPluginHasBeenReviewed() throws IOException {
        assertEquals(new TreeSet<>(REVIEWED.keySet()), registeredPlugins());
    }

    @Test
    public void theStockHttpPluginIsReplacedMethodForMethod() throws IOException {
        String bridge = read(bridgeSource());
        int core = bridge.indexOf("this.registerPlugin(com.getcapacitor.plugin.CapacitorHttp.class);");
        int app = bridge.indexOf("for (Class<? extends Plugin> pluginClass : this.initialPlugins)");
        assertTrue("the Bridge no longer registers CapacitorHttp as this test knows it", core >= 0 && app >= 0);
        assertTrue("the app's plugins must register after the core ones to replace CapacitorHttp", core < app);

        assertTrue(read(new File("src/main/java/app/lesefluss/MainActivity.java")).contains("registerPlugin(DisabledCapacitorHttp.class);"));
        assertEquals("CapacitorHttp", DisabledCapacitorHttp.class.getAnnotation(CapacitorPlugin.class).name());
        for (Method stock : com.getcapacitor.plugin.CapacitorHttp.class.getDeclaredMethods()) {
            if (stock.getAnnotation(PluginMethod.class) == null) continue;
            Method ours = methodOrNull(DisabledCapacitorHttp.class, stock);
            assertNotNull("DisabledCapacitorHttp does not answer " + stock.getName(), ours);
            assertEquals(DisabledCapacitorHttp.class, ours.getDeclaringClass());
            assertNotNull(ours.getAnnotation(PluginMethod.class));
        }
    }

    @Test
    public void everyNetworkCallSiteInTheAppHasBeenReviewed() throws IOException {
        Path root = Paths.get("src");
        TreeMap<String, Integer> found = new TreeMap<>();
        try (Stream<Path> files = Files.walk(root).filter(f -> !f.startsWith("src/test") && !f.startsWith("src/androidTest"))) {
            for (Path file : (Iterable<Path>) files.filter(f -> f.toString().endsWith(".java") || f.toString().endsWith(".kt"))::iterator) {
                Matcher m = CALL_SITE.matcher(read(file.toFile()));
                int count = 0;
                while (m.find()) count++;
                if (count > 0) found.put(root.relativize(file).toString().replace('\\', '/'), count);
            }
        }
        assertEquals(REVIEWED_CALL_SITES, found);
    }

    @Test
    public void theGuardStartsWithTheProcess() throws IOException {
        assertTrue(read(new File("src/main/AndroidManifest.xml")).contains("android:name=\".LeseflussApplication\""));
        String application = read(new File("src/main/java/app/lesefluss/LeseflussApplication.java"));
        assertTrue(application.contains("void attachBaseContext(") && application.contains("PlainHttpGuard.install();"));
    }

    @Test
    public void theConnectorTakesItsPlainHttpHostOnlyFromWhatNativeCodeConfirmed() throws IOException {
        String plugin = read(new File("src/main/java/app/lesefluss/ConnectorHttpPlugin.java"));
        assertTrue(plugin.contains("confirmedHosts.hostOf(call.getString(\"plainHttpGrant\""));
        assertFalse(plugin.contains("\"plainHttpHost\""));
    }

    @Test
    public void theMainWebViewChecksPlainHttpBeforeAnyRequestGoesOut() throws IOException {
        String client = read(new File("src/main/java/app/lesefluss/ImageProxyWebViewClient.java"));
        int intercept = client.indexOf("public WebResourceResponse shouldInterceptRequest(");
        int guard = client.indexOf("CleartextGuard.mainWebViewRefuses(", intercept);
        assertTrue(intercept >= 0 && guard > intercept);
        assertTrue(guard < client.indexOf("super.shouldInterceptRequest(", intercept));
        assertTrue(guard < client.indexOf(".newCall(", intercept));
    }

    @Test
    public void onlyADebuggableBuildWithAnHttpServerUrlSkipsTheGuard() {
        assertTrue(LeseflussApplication.skipsPlainHttpGuard(true, "http://localhost:5173"));
        assertFalse(LeseflussApplication.skipsPlainHttpGuard(false, "http://localhost:5173"));
        assertFalse(LeseflussApplication.skipsPlainHttpGuard(true, "https://localhost"));
        assertFalse(LeseflussApplication.skipsPlainHttpGuard(true, null));
    }

    @Test
    public void plainHttpGuardRefusesHttpAndLeavesHttpsToThePlatform() throws IOException {
        assertNull(PlainHttpGuard.FACTORY.createURLStreamHandler("https"));
        assertNull(PlainHttpGuard.FACTORY.createURLStreamHandler("file"));
        assertNotNull(PlainHttpGuard.FACTORY.createURLStreamHandler("HTTP"));

        PlainHttpGuard.install();
        PlainHttpGuard.install();
        assertThrows(IOException.class, () -> new URL("http://example.com/").openConnection());
        assertThrows(IOException.class, () -> new URL("HTTP://192.168.0.10:8080/a").openConnection(Proxy.NO_PROXY));
        // openConnection does not connect: no request leaves this test.
        assertTrue(new URL("https://example.com/").openConnection() instanceof HttpURLConnection);
    }

    private static TreeSet<String> registeredPlugins() throws IOException {
        TreeSet<String> found = new TreeSet<>();
        collect(found, "core:", read(bridgeSource()), "this\\.registerPlugin\\(com\\.getcapacitor\\.plugin\\.(\\w+)\\.class\\)");
        collect(found, "gradle:", read(new File("capacitor.build.gradle")), "implementation project\\(':([\\w-]+)'\\)");
        collect(found, "app:", read(new File("src/main/java/app/lesefluss/MainActivity.java")), "registerPlugin\\((\\w+)\\.class\\)");
        assertTrue("found no Capacitor core plugins", found.contains("core:CapacitorHttp"));
        return found;
    }

    private static void collect(TreeSet<String> into, String prefix, String text, String regex) {
        Matcher m = Pattern.compile(regex).matcher(text);
        while (m.find()) into.add(prefix + m.group(1));
    }

    private static File bridgeSource() throws IOException {
        Matcher m = Pattern.compile("project\\(':capacitor-android'\\)\\.projectDir = new File\\('([^']+)'\\)")
                .matcher(read(new File("../capacitor.settings.gradle")));
        assertTrue("capacitor.settings.gradle names no capacitor-android", m.find());
        File bridge = new File(new File("..", m.group(1)), "src/main/java/com/getcapacitor/Bridge.java");
        assertTrue(bridge + " is missing", bridge.isFile());
        return bridge;
    }

    private static Method methodOrNull(Class<?> type, Method like) {
        return Stream.of(type.getMethods())
                .filter(m -> m.getName().equals(like.getName()))
                .filter(m -> java.util.Arrays.equals(m.getParameterTypes(), like.getParameterTypes()))
                .findFirst()
                .orElse(null);
    }

    private static String read(File file) throws IOException {
        return new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8);
    }
}
