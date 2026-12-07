package app.lesefluss;

import static org.junit.Assert.assertEquals;

import android.view.Menu;
import java.lang.reflect.Proxy;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Test;

public class ReaderWebViewMenuTest {
    private static Menu countingClears(AtomicInteger clears) {
        return (Menu) Proxy.newProxyInstance(
                Menu.class.getClassLoader(),
                new Class<?>[] {Menu.class},
                (proxy, method, args) -> {
                    if (method.getName().equals("clear")) clears.incrementAndGet();
                    return null;
                });
    }

    @Test
    public void theReaderEmptiesTheMenuOverBookText() {
        AtomicInteger clears = new AtomicInteger();
        ReaderWebView.emptyUnlessEditing(countingClears(clears), true, false);
        assertEquals(1, clears.get());
    }

    @Test
    public void aTextFieldKeepsItsMenuInTheReader() {
        AtomicInteger clears = new AtomicInteger();
        ReaderWebView.emptyUnlessEditing(countingClears(clears), true, true);
        assertEquals(0, clears.get());
    }

    @Test
    public void outsideTheReaderTheMenuStays() {
        AtomicInteger clears = new AtomicInteger();
        ReaderWebView.emptyUnlessEditing(countingClears(clears), false, false);
        assertEquals(0, clears.get());
    }
}
