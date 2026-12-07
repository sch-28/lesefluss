package app.lesefluss;

import static org.junit.Assert.assertEquals;

import android.media.session.PlaybackState;
import org.junit.Test;

public class TtsPlayerStateTest {
    @Test
    public void stopLeavesTheSessionStoppedNotPaused() {
        assertEquals(PlaybackState.STATE_STOPPED, TtsPlayer.sessionState(false, false));
    }

    @Test
    public void pauseAndPlayKeepTheirStates() {
        assertEquals(PlaybackState.STATE_PAUSED, TtsPlayer.sessionState(false, true));
        assertEquals(PlaybackState.STATE_PLAYING, TtsPlayer.sessionState(true, true));
    }
}
