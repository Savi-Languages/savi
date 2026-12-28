package com.savilanguages.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "SaviCredentials")
public class SaviCredentials extends Plugin {
  private static final String ALIAS = "savi-session";

  private SharedPreferences prefs() {
    return getContext().getSharedPreferences("savi-secure-session", Context.MODE_PRIVATE);
  }

  private SecretKey key() throws Exception {
    KeyStore store = KeyStore.getInstance("AndroidKeyStore");
    store.load(null);
    if (!store.containsAlias(ALIAS)) {
      KeyGenerator generator =
          KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
      generator.init(
          new KeyGenParameterSpec.Builder(
                  ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
              .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
              .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
              .build());
      generator.generateKey();
    }
    return (SecretKey) store.getKey(ALIAS, null);
  }

  @PluginMethod
  public void get(PluginCall call) {
    try {
      String name = call.getString("key");
      if (name == null) throw new Exception();
      String value = prefs().getString(name, null);
      JSObject result = new JSObject();
      if (value == null) {
        result.put("value", org.json.JSONObject.NULL);
      } else {
        String[] parts = value.split(":", 2);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(
            Cipher.DECRYPT_MODE,
            key(),
            new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
        result.put(
            "value",
            new String(
                cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)),
                java.nio.charset.StandardCharsets.UTF_8));
      }
      call.resolve(result);
    } catch (Exception e) {
      call.reject("Secure session could not be read");
    }
  }

  @PluginMethod
  public void set(PluginCall call) {
    try {
      String name = call.getString("key"), value = call.getString("value");
      if (name == null || value == null) throw new Exception();
      Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
      cipher.init(Cipher.ENCRYPT_MODE, key());
      String encrypted =
          Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP)
              + ":"
              + Base64.encodeToString(
                  cipher.doFinal(value.getBytes(java.nio.charset.StandardCharsets.UTF_8)),
                  Base64.NO_WRAP);
      if (!prefs().edit().putString(name, encrypted).commit()) throw new Exception();
      call.resolve();
    } catch (Exception e) {
      call.reject("Secure session could not be saved");
    }
  }

  @PluginMethod
  public void remove(PluginCall call) {
    String name = call.getString("key");
    if (name == null || !prefs().edit().remove(name).commit()) {
      call.reject("Secure session could not be removed");
      return;
    }
    // Revoke native cold-resume access when Supabase removes its session,
    // before resolving the credential operation back to a possibly dying UI.
    if (name.startsWith("sb-") && name.endsWith("-auth-token")) {
      getActivity().runOnUiThread(() -> {
        PlaybackService.selectOwner(getContext(), "");
        call.resolve();
      });
    } else call.resolve();
  }
}
