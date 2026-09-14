package com.savilanguages.mobile;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle state) {
    registerPlugin(SaviCredentials.class);
    registerPlugin(SaviPlayback.class);
    super.onCreate(state);
  }
}
