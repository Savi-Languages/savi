package com.savilanguages.mobile;

import android.os.Bundle;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import androidx.core.view.WindowCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle state) {
    registerPlugin(SaviCredentials.class);
    registerPlugin(SaviPlayback.class);
    registerPlugin(SaviMedia.class);
    registerPlugin(SaviSpeech.class);
    registerPlugin(SaviShare.class);
    registerPlugin(SaviInbox.class);
    registerPlugin(SaviTranscription.class);
    registerPlugin(SaviCapture.class);
    registerPlugin(SaviAnki.class);
    super.onCreate(state);
    getWindow().setBackgroundDrawable(new ColorDrawable(Color.rgb(16, 19, 24)));
    WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView())
        .setAppearanceLightStatusBars(false);
    WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView())
        .setAppearanceLightNavigationBars(false);
  }
}
