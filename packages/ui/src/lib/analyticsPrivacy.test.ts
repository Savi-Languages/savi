import { describe, expect, it } from "vitest";
import { redactRoutePath } from "./navigation";

const T1 = "0123456789abcdef";
const T2 = "fedcba9876543210";
import {
  POSTHOG_PRIVACY_CONFIG,
  redactCapturedEvent,
  redactProperties,
  redactUrl,
} from "./analyticsPrivacy";

const EPISODE_URL = `https://savi.example/relisten/show/${T1}/episode/${T2}?x=1#frag`;

describe("redactRoutePath", () => {
  it("replaces show and episode tokens with placeholders", () => {
    expect(redactRoutePath(`/relisten/show/${T1}/episode/${T2}`)).toBe("/relisten/show/:show/episode/:episode");
    expect(redactRoutePath(`/relisten/episode/${T2}/synthesis`)).toBe("/relisten/episode/:episode/synthesis");
    expect(redactRoutePath(`/relisten/show/${T1}`)).toBe("/relisten/show/:show");
  });

  it("a title-bearing path from an older build collapses without its titles", () => {
    expect(redactRoutePath("/relisten/show/Some%20Show/episode/Go%20Live%2FS01E15")).toBe("/relisten");
  });

  it("keeps the fixed screens as they are", () => {
    for (const p of ["/relisten", "/review", "/media", "/media/movies", "/stats", "/stats/words", "/stats/words/browse", "/settings"]) {
      expect(redactRoutePath(p)).toBe(p);
    }
    expect(redactRoutePath("/")).toBe("/");
  });

  it("collapses anything unknown — unknown paths are unknown content", () => {
    expect(redactRoutePath("/Go%20Live%20Your%20Way")).toBe("/:other");
    expect(redactRoutePath("/qa/review.html")).toBe("/:other");
  });
});

describe("redactUrl / redactProperties", () => {
  it("keeps the origin, templates the path, drops query and fragment", () => {
    expect(redactUrl(EPISODE_URL)).toBe("https://savi.example/relisten/show/:show/episode/:episode");
    expect(redactUrl(`/relisten/show/${T1}?q=1`)).toBe("/relisten/show/:show");
    expect(redactUrl("not a url")).toBe("/:other");
  });

  it("rewrites every URL-ish property posthog-js adds, and drops page text", () => {
    const out = redactProperties({
      $current_url: EPISODE_URL,
      $pathname: `/relisten/show/${T1}/episode/${T2}`,
      $referrer: EPISODE_URL,
      $initial_current_url: EPISODE_URL,
      $initial_pathname: `/relisten/show/${T1}/episode/${T2}`,
      $prev_pageview_pathname: `/relisten/show/${T1}`,
      $referring_domain: "savi.example",
      title: "Go Live Your Way — S01E15",
      $el_text: "S01E15 Episode 15",
      event_code: "episode_playback_completed",
      source: "drive",
    })!;
    expect(JSON.stringify(out)).not.toMatch(/Go|S01E15|0123456789abcdef|fedcba9876543210/);
    expect(out.$pathname).toBe("/relisten/show/:show/episode/:episode");
    expect(out.$referring_domain).toBe("savi.example");
    expect(out.source).toBe("drive");
    expect(out.event_code).toBe("episode_playback_completed");
  });
});

describe("autocaptured links and sentinels", () => {
  it("strips href / attr__href from $elements_chain and $elements", () => {
    const chain =
      'a.link:attr__class="link"attr__href="https://www.themoviedb.org/tv/1399/season/1/episode/2"href="https://www.themoviedb.org/tv/1399/season/1/episode/2"nth-child="1";div.card:nth-child="2"';
    const out = redactProperties({
      $elements_chain: chain,
      $elements: [{ tag_name: "a", href: "https://www.themoviedb.org/tv/1399", attr__href: "https://x/y", nth_child: 1 }],
    })!;
    expect(JSON.stringify(out)).not.toMatch(/themoviedb|https:\/\/x/);
    expect(out.$elements_chain).toContain('a.link:attr__class="link"');
    expect(out.$elements_chain).toContain("div.card");
    expect(out.$elements).toEqual([{ tag_name: "a", nth_child: 1 }]);
  });

  it("keeps posthog's $direct referrer, and names the desktop webview's scheme", () => {
    expect(redactUrl("$direct")).toBe("$direct");
    expect(redactUrl(`tauri://localhost/relisten/show/${T1}`)).toBe("tauri://localhost/relisten/show/:show");
  });
});

describe("before_send", () => {
  it("redacts properties and the $set / $set_once person properties", () => {
    const event = redactCapturedEvent({
      event: "$pageview",
      properties: { $current_url: EPISODE_URL },
      $set: { $current_url: EPISODE_URL },
      $set_once: { $initial_pathname: `/relisten/show/${T1}/episode/${T2}` },
    });
    expect(JSON.stringify(event)).not.toMatch(/0123456789abcdef|fedcba9876543210/);
    expect(event.event).toBe("$pageview");
  });

  it("passes a dropped event through", () => {
    expect(redactCapturedEvent(null)).toBeNull();
  });
});

describe("the PostHog init config both hosts spread", () => {
  it("never sends clicked text, attributes, or session recordings, and redacts every event", () => {
    expect(POSTHOG_PRIVACY_CONFIG.mask_all_text).toBe(true);
    expect(POSTHOG_PRIVACY_CONFIG.mask_all_element_attributes).toBe(true);
    expect(POSTHOG_PRIVACY_CONFIG.disable_session_recording).toBe(true);
    expect(POSTHOG_PRIVACY_CONFIG.session_recording.maskTextSelector).toBe("*");
    expect(POSTHOG_PRIVACY_CONFIG.before_send).toBe(redactCapturedEvent);
    // Paths that bypass before_send are pinned off in code, not left to the
    // project's remote settings.
    expect(POSTHOG_PRIVACY_CONFIG.advanced_disable_flags).toBe(true);
    expect(POSTHOG_PRIVACY_CONFIG.capture_heatmaps).toBe(false);
    expect(POSTHOG_PRIVACY_CONFIG.capture_performance).toBe(false);
    expect(POSTHOG_PRIVACY_CONFIG.enable_recording_console_log).toBe(false);
    expect(POSTHOG_PRIVACY_CONFIG.logs.captureConsoleLogs).toBe(false);
  });

  it("is actually wired into both hosts' posthog.init", () => {
    const hosts = import.meta.glob<string>(["../../../../apps/web/src/posthog.ts", "../../../../apps/desktop/src/posthog.ts"], {
      query: "?raw",
      import: "default",
      eager: true,
    });
    expect(Object.keys(hosts)).toHaveLength(2);
    for (const [path, src] of Object.entries(hosts)) {
      expect(src, path).toMatch(/posthog\.init\([^)]*\{\s*(?:\/\/[^\n]*\n\s*)*\.\.\.POSTHOG_PRIVACY_CONFIG/);
    }
  });
});
