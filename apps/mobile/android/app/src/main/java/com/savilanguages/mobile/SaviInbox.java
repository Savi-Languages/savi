package com.savilanguages.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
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
  private final InboxSession session = new InboxSession();

  private SharedPreferences prefs() {
    return getContext().getSharedPreferences("inbox", Context.MODE_PRIVATE);
  }

  private void notice(String text) {
    getActivity().runOnUiThread(() ->
        Toast.makeText(getContext(), text, Toast.LENGTH_LONG).show());
  }

  @Override
  protected void handleOnNewIntent(Intent intent) {
    if (!Intent.ACTION_SEND.equals(intent.getAction())) return;
    Intent share = new Intent(intent);
    long capturedAt = System.currentTimeMillis();
    intent.setAction(null);
    if (!session.receive(prefs().getString("owner", ""),
        account -> save(share, account, capturedAt))) retryShare();
  }

  private void retryShare() {
    notice("Open Soak, check your account, then share again.");
  }

  private InboxSource source(Intent share, Uri uri, long at) {
    if (uri != null) {
      String name = OpenableColumns.DISPLAY_NAME;
      try (Cursor cursor = getContext().getContentResolver()
          .query(uri, new String[] {name}, null, null, null)) {
        if (cursor != null && cursor.moveToFirst()) {
          int index = cursor.getColumnIndex(name);
          if (index >= 0) {
            InboxSource source = new InboxSource(cursor.getString(index), at);
            if (!source.name.isEmpty()) return source;
          }
        }
      } catch (RuntimeException unavailable) {
        // Some providers grant stream access but no metadata query.
      }
    }
    for (String key : new String[] {Intent.EXTRA_TITLE, Intent.EXTRA_SUBJECT}) {
      CharSequence title = share.getCharSequenceExtra(key);
      if (title == null) continue;
      InboxSource source = new InboxSource(title.toString(), at);
      if (!source.name.isEmpty()) return source;
    }
    return new InboxSource(null, at);
  }

  private void save(Intent share, InboxSession.Owner account, long at) {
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
            store.stage(in, type, source(share, uri, at));
          }
        } else {
          CharSequence text = share.getCharSequenceExtra(Intent.EXTRA_TEXT);
          if (!"text/plain".equals(type) || text == null ||
              text.length() > 1000000) throw new IOException();
          byte[] bytes = text.toString().getBytes(StandardCharsets.UTF_8);
          store.stage(new ByteArrayInputStream(bytes), type,
              source(share, null, at));
        }
        account.check();
        notifyListeners("pending", new JSObject());
        notice("Open Import → Immersion inbox in Soak to review.");
      } catch (Exception error) {
        if (!account.isActive()) {
          retryShare();
          return;
        }
        notice("Cannot save this share. Check format and storage. " +
            "Audio limit 32 MiB, other files 16 MiB.");
      }
    });
  }

  @PluginMethod public void selectOwner(PluginCall call) {
    String owner = call.getString("owner", "");
    if (!session.select(owner)) retryShare();
    prefs().edit().putString("owner", owner).apply();
    call.resolve();
  }

  @Override
  protected void handleOnDestroy() {
    session.select("");
  }

  private InboxStage checked(PluginCall call) throws Exception {
    String selected = call.getString("owner", "");
    return new InboxStage(getContext().getFilesDir(), session.checked(selected));
  }

  @PluginMethod public void list(PluginCall call) {
    try {
      JSArray items = new JSArray();
      for (File file : checked(call).list()) {
        JSObject row = new JSObject();
        row.put("id", file.getName());
        row.put("uri", Uri.fromFile(file).toString());
        InboxSource source = InboxSource.read(file);
        if (source != null) {
          row.put("source", source.name);
          row.put("capturedAt", source.capturedAt);
        }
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
      checked(call).remove(call.getString("id", ""));
      call.resolve();
    } catch (Exception error) {
      call.reject("Cannot remove this share. Retry.");
    }
  }
}
