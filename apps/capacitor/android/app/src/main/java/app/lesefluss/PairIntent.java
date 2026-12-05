package app.lesefluss;

import android.content.Intent;
import android.net.Uri;
import java.util.regex.Pattern;

/**
 * The website's "Open in Lesefluss" hand-off for a pair link carries the code in
 * the intent extra "code", since an intent URL has no fragment of its own. This
 * puts it back into the fragment, where the app's deep-link parser reads it.
 */
final class PairIntent {
    private static final Pattern CODE = Pattern.compile("^[A-HJ-NP-Z2-9]{8}\\.[A-HJ-NP-Z2-9]{16}$");

    private PairIntent() {}

    static void restoreFragment(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        Uri data = intent.getData();
        if (data == null || !"https".equals(data.getScheme()) || !"lesefluss.app".equals(data.getHost())) return;
        if (!"/pair".equals(data.getPath())) return;
        String code = intent.getStringExtra("code");
        intent.removeExtra("code");
        if (code == null || !CODE.matcher(code).matches()) return;
        intent.setData(Uri.parse("https://lesefluss.app/pair#" + code));
    }
}
