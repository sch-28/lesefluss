package app.lesefluss;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class ConfirmedHostsTest {
    @Test
    public void aRequestNamesItsPlainHttpHostByIdNotByHost() {
        ConfirmedHosts hosts = new ConfirmedHosts();
        String id = hosts.confirm("http://nas.local:8080/opds");
        assertEquals("nas.local", hosts.hostOf(id));
        assertTrue(CleartextGuard.connectorMaySend("http://nas.local:8080/opds/x", hosts.hostOf(id)));

        assertNull(hosts.hostOf("nas.local"));
        assertNull(hosts.hostOf("made-up-id"));
        assertNull(hosts.hostOf(null));
        assertFalse(CleartextGuard.connectorMaySend("http://evil.example/", hosts.hostOf("evil.example")));
        assertFalse(CleartextGuard.connectorMaySend("http://evil.example/", hosts.hostOf(id)));
    }

    @Test
    public void oneHostKeepsOneIdAndOnlyPlainHttpAddressesAreConfirmed() {
        ConfirmedHosts hosts = new ConfirmedHosts();
        String id = hosts.confirm("http://nas.local/a");
        assertEquals(id, hosts.confirm("http://NAS.local:9000/b"));
        assertNotEquals(id, hosts.confirm("http://other.local/"));
        assertNull(hosts.confirm("https://nas.local/"));
        assertNull(hosts.confirm("http://u:p@nas.local/"));
        assertNull(hosts.confirm(null));
    }
}
