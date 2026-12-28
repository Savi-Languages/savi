package com.savilanguages.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.widget.Toast;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;

@CapacitorPlugin(name = "SaviInbox")
public class SaviInbox extends Plugin {
  private static final ExecutorService worker =
      Executors.newSingleThreadExecutor();

  private SharedPreferences prefs() {
    return getContext().getSharedPreferences("inbox", Context.MODE_PRIVATE);
  }

  private String owner() {
    return prefs().getString("owner", "");
  }

  private void notice(String text) {
    getActivity().runOnUiThread(() ->
        Toast.makeText(getContext(), text, Toast.LENGTH_LONG).show());
  }

  @Override
  protected void handleOnNewIntent(Intent intent) {
    if (!Intent.ACTION_SEND.equals(intent.getAction())) return;
    String account = owner();
    Intent share = new Intent(intent);
    intent.setAction(null);
    if (account.isEmpty()) {
      notice("Sign in to Soak first, then share again.");
      return;
    }
    worker.execute(() -> {
      try {
        InboxStage store = new InboxStage(getContext().getFilesDir(), account);
        String type = share.getType();
        if (type == null) throw new IOException();
        InboxStage.extension(type);
        Uri uri = share.getParcelableExtra(Intent.EXTRA_STREAM);
        if (uri != null) {
          if (!"content".equals(uri.getScheme()) ||
              (share.getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION) == 0 ||
              (getContext().getPackageName() + ".fileprovider")
                  .equals(uri.getAuthority())) throw new IOException();
          try (InputStream in = getContext().getContentResolver()
              .openInputStream(uri)) {
            if (in == null) throw new IOException();
            store.stage(in, type);
          }
        } else {
          CharSequence text = share.getCharSequenceExtra(Intent.EXTRA_TEXT);
          if (!"text/plain".equals(type) || text == null ||
              text.length() > 1000000) throw new IOException();
          byte[] bytes = text.toString().getBytes(StandardCharsets.UTF_8);
          store.stage(new ByteArrayInputStream(bytes), type);
        }
        if (account.equals(owner())) {
          notifyListeners("pending", new JSObject());
          notice("Open Import → Immersion inbox in Soak to review.");
        }
      } catch (Exception error) {
        notice("Cannot save this share. Check format and storage. " +
            "Audio limit 32 MiB, other files 16 MiB.");
      }
    });
  }

  @PluginMethod public void selectOwner(PluginCall call) {
    prefs().edit().putString("owner", call.getString("owner", "")).apply();
    call.resolve();
  }

  private InboxStage checked(PluginCall call) throws Exception {
    String selected = call.getString("owner", "");
    if (!owner().equals(selected)) throw new IOException();
    return new InboxStage(getContext().getFilesDir(), selected);
  }

  @PluginMethod public void list(PluginCall call) {
    try {
      JSArray items = new JSArray();
      for (File file : checked(call).list()) {
        JSObject row = new JSObject();
        row.put("id", file.getName());
        row.put("uri", Uri.fromFile(file).toString());
        items.put(row);
      }
      JSObject result = new JSObject();
      result.put("items", items);
      checked(call);
      call.resolve(result);
    } catch (Exception error) {
      call.reject("Reopen the inbox to retry.");
    }
  }

  @PluginMethod public void remove(PluginCall call) {
    try {
      File file = checked(call).resolve(call.getString("id", ""));
      if (file.exists() && !file.delete()) throw new IOException();
      call.resolve();
    } catch (Exception error) {
      call.reject("Cannot remove this share. Retry.");
    }
  }
}
