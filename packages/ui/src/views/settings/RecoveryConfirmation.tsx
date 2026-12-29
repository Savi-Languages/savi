import PreferenceSwitch from "../PreferenceSwitch";
import Icon from "../Icon";
import { useState } from "react";

export function RecoveryConfirmation({
  recoverable,
  recovering,
  confirm,
}: {
  recoverable: number;
  recovering: boolean;
  confirm: () => void;
}) {
  const [ownsLegacy, setOwnsLegacy] = useState(false);
  return (
    <section className="account-recovery">
      <p>
        You have {recoverable} {recoverable === 1 ? "event" : "events"} without
        an account. Recover only the activity that belongs to you.
      </p>
      <p className="coast-recovery-help">
        Recovered events will join the queue for this account. Other accounts’
        records stay separate.
      </p>
      <PreferenceSwitch
        className="account-owner"
        role="checkbox"
        inputFirst
        checked={ownsLegacy}
        onChange={setOwnsLegacy}
      >
        This older activity belongs to me.
      </PreferenceSwitch>
      <button
        type="button"
        disabled={!ownsLegacy || recovering}
        className="coast-sheet-done"
        onClick={() => {
          setOwnsLegacy(false);
          confirm();
        }}
      >
        <Icon name="refresh" size={17} /> Recover my activity
      </button>
    </section>
  );
}
