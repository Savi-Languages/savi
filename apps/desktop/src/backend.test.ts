import { expect, it } from "vitest";
import { desktopBackend } from "./backend";
it(
  "Feature Test cannot accidentally use production credentials against the " +
    "production API",
  () => {
    expect(
      desktopBackend(
        "dev.leoncao.savi.features",
        "https://savi.tianxiaocao.com",
      ),
    ).toBe("http://127.0.0.1:8083");
    expect(
      desktopBackend("dev.leoncao.savi.features", "http://127.0.0.1:8080"),
    ).toBe("http://127.0.0.1:8080");
    expect(
      desktopBackend(
        "dev.leoncao.savi.features",
        "http://localhost.evil.test:8080",
      ),
    ).toBe("http://127.0.0.1:8083");
    expect(
      desktopBackend("dev.leoncao.savi", "https://savi.tianxiaocao.com"),
    ).toBe("https://savi.tianxiaocao.com");
  },
);
