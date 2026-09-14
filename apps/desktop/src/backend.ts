/** The isolated Feature Test bundle must never inherit a production URL from
 * a developer's .env. Production bundles keep their configured endpoint. */
export function desktopBackend(identifier: string, configured: string): string {
  if (identifier !== "dev.leoncao.savi.features") return configured.trim();
  try {
    const url = new URL(configured);
    if (
      ["127.0.0.1", "localhost"].includes(url.hostname) &&
      url.protocol === "http:" &&
      ["8080", "8083"].includes(url.port) &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash
    )
      return url.origin;
  } catch {
    /* Use the dedicated loopback test proxy. */
  }
  return "http://127.0.0.1:8083";
}
