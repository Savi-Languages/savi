package com.savilanguages.mobile;

import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import androidx.core.content.FileProvider;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;

/** Explicit MIME preserves import targets for extensions Android does not know. */
@CapacitorPlugin(name="SaviShare")
public class SaviShare extends Plugin {
  @PluginMethod public void shareFile(PluginCall call) {
    getActivity().runOnUiThread(() -> {
      try {
        Uri source = Uri.parse(call.getString("url", ""));
        String mime = call.getString("mime", "application/octet-stream");
        if (!"file".equals(source.getScheme()) || source.getPath() == null ||
            !mime.matches("[A-Za-z0-9!#$&^_.+-]+/[A-Za-z0-9!#$&^_.+-]+")) throw new Exception();
        File file = AudioSandbox.resolve(new File(getContext().getCacheDir(), "exports").getPath(), source.getPath());
        if (!file.isFile()) throw new Exception();
        Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName()+".fileprovider", file);
        Intent intent = new Intent(Intent.ACTION_SEND).setType(mime)
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        intent.setClipData(ClipData.newRawUri(file.getName(), uri));
        getActivity().startActivity(Intent.createChooser(intent, "Save or share " + call.getString("title", file.getName())));
        // A chooser was opened. The receiving app alone can confirm import.
        call.resolve();
      } catch (Exception error) { call.reject("This file could not be shared. Please try again."); }
    });
  }
}
