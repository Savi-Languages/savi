import type {
  SubtitleReviewToggle,
  useSubtitleReviewPreferences,
} from "../lib/useSubtitleReviewPreferences";
import PreferenceSwitch from "./PreferenceSwitch";

export default function SubtitlePreferenceToggle({
  preferences,
  setting,
  title,
  description,
  disabled = false,
  episode = false,
}: {
  preferences: ReturnType<typeof useSubtitleReviewPreferences>;
  setting: SubtitleReviewToggle;
  title: string;
  description: string;
  disabled?: boolean;
  episode?: boolean;
}) {
  const input = {
    checked: preferences.values[setting],
    disabled: disabled || preferences.disabled,
  };
  function change(checked: boolean) {
    void preferences.save(setting, checked);
  }
  return episode ? (
    <label className="flex items-start gap-3">
      <input
        className="mt-1"
        type="checkbox"
        {...input}
        onChange={(event) => change(event.currentTarget.checked)}
      />
      <span>
        <strong className="block text-sm">{title}</strong>
        <span className="text-xs text-muted">{description}</span>
      </span>
    </label>
  ) : (
    <PreferenceSwitch
      className="subtitle-pref"
      label={title}
      {...input}
      onChange={change}
    >
      <span>
        <strong>{title}</strong>
        <small>{description}</small>
      </span>
    </PreferenceSwitch>
  );
}
