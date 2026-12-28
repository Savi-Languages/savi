import { describe, expect, it } from "vitest";
import { redactRoutePath } from "./navigation";

const T1 = "0123456789abcdef";
const T2 = "fedcba9876543210";
import {
  POSTHOG_PRIVACY_CONFIG,
  redactCapturedEvent,
  redactProperties,
  redactUrl,
  scrubErrorText,
} from "./analyticsPrivacy";

/** `posthog.init(…, { …POSTHOG_PRIVACY_CONFIG` — comments allowed between. */
const INIT_SPREADS_PRIVACY_CONFIG =
  /posthog\.init\([^)]*\{\s*(?:\/\/[^\n]*\n\s*)*\.\.\.POSTHOG_PRIVACY_CONFIG/;

const EPISODE_URL =
  `https://savi.example/relisten/show/${T1}` + `/episode/${T2}?x=1#frag`;

describe("redactRoutePath", () => {
  it("replaces show and episode tokens with placeholders", () => {
    expect(redactRoutePath(`/relisten/show/${T1}/episode/${T2}`)).toBe(
      "/relisten/show/:show/episode/:episode",
    );
    expect(redactRoutePath(`/relisten/episode/${T2}/synthesis`)).toBe(
      "/relisten/episode/:episode/synthesis",
    );
    expect(redactRoutePath(`/relisten/show/${T1}`)).toBe(
      "/relisten/show/:show",
    );
  });

  it(
    "a title-bearing path from an older " +
      "build collapses without its titles",
    () => {
      expect(
        redactRoutePath(
          "/relisten/show/Some%20Show/episode/Go%20Live%2FS01E15",
        ),
      ).toBe("/relisten");
    },
  );

  it(
    "templates a Drive-file-id episode token " +
      "too — library ids never reach analytics",
    () => {
      const id = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456";
      expect(
        redactRoutePath(`/relisten/show/${T1}/episode/${id}/synthesis`),
      ).toBe("/relisten/show/:show/episode/:episode/synthesis");
      expect(redactRoutePath(`/relisten/episode/${id}`)).toBe(
        "/relisten/episode/:episode",
      );
    },
  );

  it("keeps the fixed screens as they are", () => {
    for (const p of [
      "/relisten",
      "/review",
      "/media",
      "/media/movies",
      "/stats",
      "/stats/words",
      "/stats/words/browse",
      "/settings",
    ]) {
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
    expect(redactUrl(EPISODE_URL)).toBe(
      "https://savi.example/relisten/show/:show/episode/:episode",
    );
    expect(redactUrl(`/relisten/show/${T1}?q=1`)).toBe("/relisten/show/:show");
    expect(redactUrl("not a url")).toBe("/:other");
  });

  it(
    "rewrites every URL-ish property posthog-js adds, " + "and drops page text",
    () => {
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
      expect(JSON.stringify(out)).not.toMatch(
        /Go|S01E15|0123456789abcdef|fedcba9876543210/,
      );
      expect(out.$pathname).toBe("/relisten/show/:show/episode/:episode");
      expect(out.$referring_domain).toBe("savi.example");
      expect(out.source).toBe("drive");
      expect(out.event_code).toBe("episode_playback_completed");
    },
  );
});

describe("autocaptured links and sentinels", () => {
  it("strips href / attr__href from $elements_chain and $elements", () => {
    const chain =
      'a.link:attr__class="link"' +
      'attr__href="https://www.themoviedb.org/tv/1399/season/1/episode/2"' +
      'href="https://www.themoviedb.org/tv/1399/season/1/episode/2"' +
      'nth-child="1";div.card:nth-child="2"';
    const out = redactProperties({
      $elements_chain: chain,
      $elements: [
        {
          tag_name: "a",
          href: "https://www.themoviedb.org/tv/1399",
          attr__href: "https://x/y",
          nth_child: 1,
        },
      ],
    })!;
    expect(JSON.stringify(out)).not.toMatch(/themoviedb|https:\/\/x/);
    expect(out.$elements_chain).toContain('a.link:attr__class="link"');
    expect(out.$elements_chain).toContain("div.card");
    expect(out.$elements).toEqual([{ tag_name: "a", nth_child: 1 }]);
  });

  it(
    "drops the whole chain when an href and a " +
      "backslash meet — quoting is ambiguous then",
    () => {
      // The SDK escapes `"` inside a value but not a backslash, so `\\"` is
      // either an escaped quote or a trailing backslash plus the closing quote.
      // No parser can tell which; any guess can leave link text behind.
      const cases = [
        'a:attr__href="file:///C:/Shows/Ep 1\\"href="file:///C:/Shows/Ep ' +
          '1\\"nth-child="1";div:nth-child="2"',
        'a:href="https://x.example/?q=\\"Ep 1\\""nth-child="1"',
        // An escaped quote followed by what LOOKS like the next attribute, or
        // the ';' between elements:
        'a:href="https://x.example/?t=\\"x="Ep 1 Secret\\""nth-child="1"',
        'a:href="https://x.example/?t=\\";Ep 1 Secret\\""nth-child="1"',
      ];
      for (const chain of cases) {
        const out = redactProperties({ $elements_chain: chain })!;
        expect(out.$elements_chain, chain).toBe("");
      }
    },
  );

  it("keeps a chain with backslashes but no link untouched", () => {
    const chain = 'div.card:attr__class="a\\b"nth-child="2"';
    expect(redactProperties({ $elements_chain: chain })!.$elements_chain).toBe(
      chain,
    );
  });

  it(
    "keeps posthog's $direct referrer, " +
      "and names the desktop webview's scheme",
    () => {
      expect(redactUrl("$direct")).toBe("$direct");
      expect(redactUrl(`tauri://localhost/relisten/show/${T1}`)).toBe(
        "tauri://localhost/relisten/show/:show",
      );
    },
  );
});

describe("$exception events (hard constraint #2)", () => {
  // Exactly what ApiError produces (api.ts): the path embeds the episode id,
  // which holds titles — spaces included, so no cut at whitespace is safe.
  const apiMessage =
    "HTTP 404 from savi.example/v2/episodes/ingest:Go Live Your Way/S01E15 " +
    "Episode 15/takes — episode has no take store";

  it(
    "keeps the status and host of an ApiError message, " +
      "drops the path and everything after",
    () => {
      expect(scrubErrorText(apiMessage)).toBe(
        "HTTP 404 from savi.example/v2/:path",
      );
      expect(scrubErrorText("could not reach savi.example")).toBe(
        "could not reach savi.example",
      );
      expect(scrubErrorText("TypeError: x is undefined")).toBe(
        "TypeError: x is undefined",
      );
      expect(
        scrubErrorText(
          `failed at https://savi.example/relisten/show/${T1}?a=b and more`,
        ),
      ).toBe("failed at https://savi.example/relisten/show/:show");
    },
  );

  it(
    "before_send scrubs $exception_list values, " +
      "$exception_message, and drops $exception_steps",
    () => {
      const event = redactCapturedEvent({
        event: "$exception",
        properties: {
          $exception_list: [
            {
              type: "ApiError",
              value: apiMessage,
              mechanism: { handled: false },
              stacktrace: { frames: [] },
            },
          ],
          $exception_message: apiMessage,
          $exception_steps: [{ $message: "opened Go Live Your Way" }],
        },
      });
      const text = JSON.stringify(event);
      expect(text).not.toMatch(/Go Live|S01E15|take store/);
      const list = event.properties!.$exception_list as {
        type: string;
        value: string;
        mechanism: unknown;
      }[];
      expect(list[0]).toMatchObject({
        type: "ApiError",
        value: "HTTP 404 from savi.example/v2/:path",
        mechanism: { handled: false },
      });
      expect(event.properties!.$exception_steps).toBeUndefined();
    },
  );
});

describe("before_send", () => {
  it("redacts properties and the $set / $set_once person properties", () => {
    const event = redactCapturedEvent({
      event: "$pageview",
      properties: { $current_url: EPISODE_URL },
      $set: { $current_url: EPISODE_URL },
      $set_once: { $initial_pathname: `/relisten/show/${T1}/episode/${T2}` },
    });
    expect(JSON.stringify(event)).not.toMatch(
      /0123456789abcdef|fedcba9876543210/,
    );
    expect(event.event).toBe("$pageview");
  });

  it("passes a dropped event through", () => {
    expect(redactCapturedEvent(null)).toBeNull();
  });
});

describe("the PostHog init config both hosts spread", () => {
  it(
    "never sends clicked text, attributes, " +
      "or session recordings, and redacts every event",
    () => {
      expect(POSTHOG_PRIVACY_CONFIG.mask_all_text).toBe(true);
      expect(POSTHOG_PRIVACY_CONFIG.mask_all_element_attributes).toBe(true);
      expect(POSTHOG_PRIVACY_CONFIG.disable_session_recording).toBe(true);
      expect(POSTHOG_PRIVACY_CONFIG.session_recording.maskTextSelector).toBe(
        "*",
      );
      expect(POSTHOG_PRIVACY_CONFIG.before_send).toBe(redactCapturedEvent);
      // Paths that bypass before_send are pinned off in code, not left to the
      // project's remote settings.
      expect(POSTHOG_PRIVACY_CONFIG.advanced_disable_flags).toBe(true);
      expect(POSTHOG_PRIVACY_CONFIG.capture_heatmaps).toBe(false);
      expect(POSTHOG_PRIVACY_CONFIG.capture_performance).toBe(false);
      expect(POSTHOG_PRIVACY_CONFIG.enable_recording_console_log).toBe(false);
      expect(POSTHOG_PRIVACY_CONFIG.logs.captureConsoleLogs).toBe(false);
    },
  );

  it(
    "keeps console capture off by blocking remote config " +
      "— `captureConsoleLogs: false` alone is no pin",
    () => {
      // In posthog-js 1.409.5 `logs.captureConsoleLogs` can only turn console
      // capture ON; `false` defers to the project's remote setting. What keeps
      // it off is `advanced_disable_flags`, which also stops remote config from
      // loading. Dropping that flag would silently hand console capture (whose
      // lines name episodes) to the dashboard.
      expect(POSTHOG_PRIVACY_CONFIG.advanced_disable_flags).toBe(true);
    },
  );

  it("is actually wired into all three hosts' posthog.init", () => {
    const hosts = import.meta.glob<string>(
      [
        "../../../../apps/mobile/src/analytics.ts",
        "../../../../apps/web/src/posthog.ts",
        "../../../../apps/desktop/src/posthog.ts",
      ],
      {
        query: "?raw",
        import: "default",
        eager: true,
      },
    );
    expect(Object.keys(hosts)).toHaveLength(3);
    for (const [path, src] of Object.entries(hosts)) {
      expect(src, path).toMatch(INIT_SPREADS_PRIVACY_CONFIG);
    }
  });
});

it("discards sensitive fields in custom events and nested fault facts", () => {
  const data = redactCapturedEvent({
    properties: {
      episode_id: "id",
      transcript: "text",
      lemma: "casa",
      path: "/home",
      facts: { detail: "raw", count: 2, libraryId: "id" },
    },
    $set: { refreshToken: "secret", transcript_text: "private" },
  });
  expect(data).toEqual({ properties: { facts: { count: 2 } }, $set: {} });
});

it("retains only the configured public project key on SDK events", () => {
  const key = "phc_synthetic";
  const event = {
    properties: { token: key, accessToken: "private", count: 1 },
    $set: { token: key },
    $set_once: { refresh_token: "private" },
  };
  const safe = { properties: { count: 1 }, $set: {}, $set_once: {} };
  expect(redactCapturedEvent(event)).toEqual(safe);
  expect(redactCapturedEvent(event, "other")).toEqual(safe);
  expect(redactCapturedEvent(event, key)).toEqual({
    ...safe,
    properties: { count: 1, token: key },
  });
});
