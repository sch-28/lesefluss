package app.lesefluss;

import android.content.Context;
import android.graphics.Rect;
import android.util.AttributeSet;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;

import com.getcapacitor.CapacitorWebView;

/**
 * Capacitor's WebView (swapped in by res/layout/capacitor_bridge_layout_main.xml) that can hide
 * Android's floating Copy/Share menu over a text selection. The new reader draws its own
 * selection and blocks the native one, so this is a guard should a native selection still start
 * on the book. The menu is emptied rather than the mode finished: Chromium clears the selection
 * when its action mode ends. A focused text field keeps the menu for cut and paste.
 */
public class ReaderWebView extends CapacitorWebView {

    private static volatile boolean selectionMenuHidden;

    public ReaderWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    static void setSelectionMenuHidden(boolean hidden) {
        selectionMenuHidden = hidden;
    }

    static void emptyUnlessEditing(Menu menu, boolean hidden, boolean editing) {
        if (hidden && !editing) menu.clear();
    }

    @Override
    public ActionMode startActionMode(ActionMode.Callback callback, int type) {
        if (type == ActionMode.TYPE_FLOATING && callback instanceof ActionMode.Callback2) {
            return super.startActionMode(new MenuHiding((ActionMode.Callback2) callback), type);
        }
        return super.startActionMode(callback, type);
    }

    private final class MenuHiding extends ActionMode.Callback2 {
        private final ActionMode.Callback2 inner;

        MenuHiding(ActionMode.Callback2 inner) {
            this.inner = inner;
        }

        @Override
        public boolean onCreateActionMode(ActionMode mode, Menu menu) {
            boolean created = inner.onCreateActionMode(mode, menu);
            emptyUnlessEditing(menu, selectionMenuHidden, onCheckIsTextEditor());
            return created;
        }

        @Override
        public boolean onPrepareActionMode(ActionMode mode, Menu menu) {
            boolean changed = inner.onPrepareActionMode(mode, menu);
            emptyUnlessEditing(menu, selectionMenuHidden, onCheckIsTextEditor());
            return changed;
        }

        @Override
        public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
            return inner.onActionItemClicked(mode, item);
        }

        @Override
        public void onDestroyActionMode(ActionMode mode) {
            inner.onDestroyActionMode(mode);
        }

        @Override
        public void onGetContentRect(ActionMode mode, View view, Rect outRect) {
            inner.onGetContentRect(mode, view, outRect);
        }
    }
}
