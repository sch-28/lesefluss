package app.lesefluss;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class CleartextGuardTest {
    @Test
    public void everyOtherRequestStaysOnHttps() {
        assertTrue(CleartextGuard.isHttps("https://www.royalroad.com/fiction/1"));
        assertTrue(CleartextGuard.isHttps("HTTPS://example.com/a.jpg"));
        assertFalse(CleartextGuard.isHttps("http://example.com/a.jpg"));
        assertFalse(CleartextGuard.isHttps("ftp://example.com"));
        assertFalse(CleartextGuard.isHttps("not a url"));
        assertFalse(CleartextGuard.isHttps(null));
        assertTrue(CleartextGuard.isPlainHttp("http://example.com/frame"));
        assertFalse(CleartextGuard.isPlainHttp("data:text/plain,x"));
        assertFalse(CleartextGuard.isPlainHttp("https://example.com"));
        assertTrue(CleartextGuard.isHttps("https://example.com/search?q=a b|c"));
        assertTrue(CleartextGuard.isPlainHttp("http://example.com/search?q=a b|c"));
    }

    @Test
    public void aConnectorSendsHttpOnlyWhenTheUserConfirmed() {
        assertTrue(CleartextGuard.connectorMaySend("https://s3.example.com/bucket", null));
        assertFalse(CleartextGuard.connectorMaySend("http://192.168.0.10:25600/opds", null));
        assertFalse(CleartextGuard.connectorMaySend("http://192.168.0.11/opds", "192.168.0.10"));
        assertTrue(CleartextGuard.connectorMaySend("http://192.168.0.10:25600/opds", "192.168.0.10"));
    }

    @Test
    public void aConnectorNeverSendsOtherSchemesOrCredentialsInTheAddress() {
        assertFalse(CleartextGuard.connectorMaySend("file:///data/data/app.lesefluss/files", "s3.example.com"));
        assertFalse(CleartextGuard.connectorMaySend("content://media/x", "s3.example.com"));
        assertFalse(CleartextGuard.connectorMaySend("https://user:pass@s3.example.com", "s3.example.com"));
        assertFalse(CleartextGuard.connectorMaySend("https:///nohost", "s3.example.com"));
        assertFalse(CleartextGuard.connectorMaySend(null, "s3.example.com"));
    }

    @Test
    public void onlyAPlainHttpAddressWithAHostCanBeConfirmed() {
        assertEquals("nas.local", CleartextGuard.confirmableHost("http://NAS.local:8080/opds"));
        assertNull(CleartextGuard.confirmableHost("https://nas.local/opds"));
        assertNull(CleartextGuard.confirmableHost("http://user:pw@nas.local/"));
        assertNull(CleartextGuard.confirmableHost("http:///nohost"));
        assertNull(CleartextGuard.confirmableHost("file:///etc/hosts"));
        assertNull(CleartextGuard.confirmableHost(null));
    }

    @Test
    public void theMainWebViewLoadsPlainHttpOnlyFromItsOwnHost() {
        assertTrue(CleartextGuard.mainWebViewRefuses("http://evil.example/collect", "evil.example", "localhost", "localhost"));
        assertTrue(CleartextGuard.mainWebViewRefuses("http:///x", null, "localhost", null));
        assertFalse(CleartextGuard.mainWebViewRefuses("http://localhost/_capacitor_file_/a", "localhost", "localhost", null));
        assertFalse(CleartextGuard.mainWebViewRefuses("http://192.168.0.5:5173/src/main.tsx", "192.168.0.5", "localhost", "192.168.0.5"));
        assertFalse(CleartextGuard.mainWebViewRefuses("https://evil.example/collect", "evil.example", "localhost", null));
        assertFalse(CleartextGuard.mainWebViewRefuses("data:text/plain,x", null, "localhost", null));
    }
}
