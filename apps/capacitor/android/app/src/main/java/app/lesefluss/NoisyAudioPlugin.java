package app.lesefluss;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.AudioManager;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Tells the page when headphones or a Bluetooth output go away. The WebView keeps
 * playing Web Audio on the phone's speaker then; only a media session would stop it.
 */
@CapacitorPlugin(name = "NoisyAudio")
public class NoisyAudioPlugin extends Plugin {

    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (!AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) return;
            notifyListeners("becomingNoisy", new JSObject());
        }
    };

    @Override
    public void load() {
        ContextCompat.registerReceiver(
                getContext(),
                receiver,
                new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
                ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override
    protected void handleOnDestroy() {
        getContext().unregisterReceiver(receiver);
    }
}
