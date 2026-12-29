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
  return (
    <PreferenceSwitch
      className={episode ? "flex items-start gap-3" : "subtitle-pref"}
      inputClassName={episode ? "mt-1" : undefined}
      inputFirst={episode}
      role={episode ? "checkbox" : "switch"}
      label={episode ? undefined : title}
      checked={preferences.values[setting]}
      disabled={disabled || preferences.disabled}
      onChange={(checked) => void preferences.save(setting, checked)}
    >
      <span>
        <strong className={episode ? "block text-sm" : undefined}>
          {title}
        </strong>
        {episode ? (
          <span className="text-xs text-muted">{description}</span>
        ) : (
          <small>{description}</small>
        )}
      </span>
    </PreferenceSwitch>
  );
}
