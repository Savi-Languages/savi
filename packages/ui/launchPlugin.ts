import { resolve } from "node:path";
import type { Plugin } from "vite";
import { launchAppearance } from "./src/lib/launchAppearance";

export const launchPlugin = {
  name: "soak-launch-appearance",
  transformIndexHtml(html, context) {
    if (!html.includes("soak-launch")) return;
    // Development serves each app from its own root. Vite handles the
    // original relative references itself when bundling for production.
    if (context.server) {
      const path = resolve(context.server.config.root, "../../packages");
      html = html.replaceAll(
        'href="../../packages/',
        'href="/@fs/' + path.replaceAll("\\", "/") + "/",
      );
    }
    return {
      html,
      tags: [
        {
          tag: "script",
          injectTo: "head-prepend" as const,
          children: "(" + launchAppearance.toString() + ")();",
        },
      ],
    };
  },
} satisfies Plugin;
