import { useEffect, useRef, useState } from "react";
import { api } from "../lib/instances";
import { checkMix, type Copy, type SavedMix } from "../lib/offlineMix";
import { packMix, unpackMix } from "../lib/offlineMixTransfer";
import { withRequestTimeout } from "../lib/requestTimeout";
import { sha256Hex } from "../lib/sha256";
import type { SettingRow } from "../lib/types";

type Direction = "save" | "load";
type Choice = { direction: Direction; row: SettingRow };
function same(a?: SettingRow, b?: SettingRow) {
  return (
    a?.version === b?.version &&
    a?.updatedAtMs === b?.updatedAtMs &&
    a?.value === b?.value
  );
}

export default function MixTransfer({
  owner,
  lang,
  ready,
  saved,
  apply,
  disabled,
}: {
  owner: string;
  lang: string;
  ready: Copy[];
  saved: SavedMix;
  apply: (value: SavedMix) => void;
  disabled: boolean;
}) {
  const [choice, ask] = useState<Choice>();
  const [notice, say] = useState("");
  const [busy, wait] = useState(false);
  const current = useRef<AbortController>(undefined);
  const restored = useRef<SavedMix>(undefined);
  const local = saved.mix.clips.length > 0;
  useEffect(() => {
    ask(undefined);
    wait(false);
    say(restored.current === saved ? "Mix and position loaded." : "");
    restored.current = undefined;
    return () => current.current?.abort();
  }, [owner, lang, ready, saved, disabled]);

  async function transfer(direction: Direction) {
    if (busy || disabled) return;
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    const signal = request.signal;
    const device = { owner, lang, ready, signal };
    const key = "offlineMix1_" + sha256Hex(lang).slice(0, 24);
    const check = () => {
      if (signal.aborted) throw Error("Cancelled");
      checkMix(owner);
    };
    const read = async () => {
      check();
      const result = await withRequestTimeout(() =>
        api.getSettings("offlineMix", { fresh: "after-pending" }),
      );
      check();
      if (result.offline) throw Error("Offline");
      return result.settings[key];
    };
    const conflict = "The account mix changed. Check it again.";
    wait(true);
    say("Checking your account…");
    ask(undefined);
    let failure = "Reconnect and try again. Your local mix is unchanged.";
    try {
      const row = await read();
      if (choice && !same(choice.row, row)) return say(conflict);
      if (direction === "load" && !row)
        return say("Save a mix on your other device first.");
      if (!choice && row && (direction === "save" || local)) {
        ask({ direction, row });
        return say(
          direction === "save"
            ? "Replace the account mix and its position with this one?"
            : "Replace this device’s mix and position with the account copy?",
        );
      }
      say("Checking downloads…");
      failure =
        "Check that both devices have the same downloaded recordings. " +
        "Your local mix is unchanged.";
      const incoming =
        direction === "load" ? await unpackMix(row.value, device) : undefined;
      const value = incoming ? undefined : await packMix(saved, device);
      check();
      failure = "Reconnect and try again. Your local mix is unchanged.";
      if (!same(row, await read())) return say(conflict);
      check();
      if (incoming) {
        restored.current = incoming;
        apply(incoming);
      } else {
        const version = row ? row.version : 0;
        if (!Number.isSafeInteger(version) || (row && version < 1))
          return say(conflict);
        const at = Math.max(Date.now(), (row?.updatedAtMs ?? 0) + 1);
        const result = await withRequestTimeout(() =>
          api.putSetting(key, value, at, version),
        );
        check();
        if (result.value !== value || result.version !== version + 1)
          return say(conflict);
        say("Mix and position saved to your account.");
      }
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      if (status === 409) failure = conflict;
      if (status === 404 || status === 405)
        failure =
          "Mix transfer is unavailable on this server. Your mix stays here.";
      if (!signal.aborted) say(failure);
    } finally {
      if (!signal.aborted) wait(false);
    }
  }
  return (
    <details className="mix-transfer">
      <summary>Continue on another device</summary>
      <p>
        Save clip references and your position to your account. Audio and
        transcripts stay on each device. Download the same recordings on both.
      </p>
      {disabled && <small>Pause playback before transferring your mix.</small>}
      {notice && <p role="status">{notice}</p>}
      {choice ? (
        <>
          <button
            disabled={disabled || busy}
            onClick={() => void transfer(choice.direction)}
          >
            {choice.direction === "save"
              ? "Replace account mix"
              : "Replace local mix"}
          </button>
          <button
            onClick={() => {
              ask(undefined);
              say("");
            }}
          >
            Cancel
          </button>
        </>
      ) : (
        <>
          <button
            disabled={!local || disabled || busy}
            onClick={() => void transfer("save")}
          >
            Save to account
          </button>
          <button
            disabled={disabled || busy}
            onClick={() => void transfer("load")}
          >
            Load from account
          </button>
        </>
      )}
    </details>
  );
}
