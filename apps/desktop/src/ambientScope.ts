// Tell the embedded daemon which language(s) ambient capture may record.
//
// The daemon holds no cloud credential, so it cannot read `targetLanguage`
// from the settings KV itself. Same shape as daemon-auth.ts: the webview knows
// the value, the daemon needs it, so the webview pushes it over localhost —
// `POST /v2/config/ambient-langs { langs }`, authenticated by the LAN token
// from `get_server_info`.
//
// Runs on boot and on every language change. The daemon's own config default
// stays permissive (every supported language), so a failed or missing push
// leaves ambient capture recording MORE than needed rather than less: keeping
// rows the language selector hides is cheap, while dropping the language the
// user actually studies loses data that cannot be recovered.

import { invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

interface ServerInfo {
  url: string;
  token: string;
  tls: boolean;
}

export async function pushAmbientScope(lang: string): Promise<void> {
  const target = lang.trim();
  if (!target) return; // never narrow to nothing — that reads as "capture off"
  let info: ServerInfo;
  try {
    info = await invoke<ServerInfo>("get_server_info");
  } catch {
    return; // embedded daemon not up (web host, or still starting)
  }
  try {
    const res = await tauriFetch(
      `${info.url.replace(/\/+$/, "")}/v2/config/ambient-langs`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${info.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ langs: [target] }),
      },
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    // Non-fatal by design: the permissive default still records the studied
    // language, so the only cost is some extra rows.
    console.warn(
      "[savi] ambient language scope push failed; daemon keeps its default",
      e,
    );
  }
}
