import { expect, test } from "@playwright/test";

test("Saved opens each bookmark and retries removal independently", async ({
  page,
}, info) => {
  await page.addInitScript(
    (dark) => localStorage.setItem("soak.appearance", dark ? "dark" : "light"),
    info.project.name === "desktop",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(/^https?:/, (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort(),
  );
  await page.goto(
    "/qa/reading.html?shows&library&coastHome&searchItems" +
      "&savedOrigin&failBookmarkOnce",
    { waitUntil: "commit" },
  );
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: "Stats" })
    .click();
  await button("Saved").click();
  for (const passage of [4, 2]) {
    await button("Passages").click();
    const saved = page.getByRole("region", { name: "Saved passages" });
    const entries = saved.getByRole("button", { name: /Passage \d/ });
    await expect(entries).toHaveCount(2);
    await page
      .getByRole("searchbox", { name: "Search words or titles" })
      .fill("灯台");
    await expect(entries).toHaveCount(2);
    await page.screenshot({ path: info.outputPath("saved.png") });
    await saved
      .getByRole("button", { name: new RegExp("Passage " + passage) })
      .click();
    await expect(button("Open passage " + passage)).toBeInViewport();
    await button("Book options").click();
    await button("Book contents").click();
    await expect(page.getByLabel("Go to passage")).toHaveValue(String(passage));
    await button("Close Book contents").click();
    await button("Back to Saved").click();
  }
  await button("Words").click();
  await page.locator(".saved-entry").first().click();
  await button("Remove from Saved").click();
  await expect(page.getByRole("alert")).toContainText("Couldn’t remove");
  await button("Remove from Saved").click();
  await expect(page.locator(".saved-entry")).toHaveCount(0);
  await button("Passages").click();
  await expect(
    page
      .getByRole("region", { name: "Saved passages" })
      .getByRole("button", { name: /Passage \d/ }),
  ).toHaveCount(2);
});

test("shelf display choices persist together for this profile", async ({
  page,
}) => {
  const load = () =>
    page.goto("/qa/reading.html?shows", { waitUntil: "commit" });
  const prefs = () =>
    page.getByRole("button", { name: "Book display" }).click();
  await load();
  await prefs();
  const group = page.getByRole("switch", { name: "Group by series" });
  const details = page.getByRole("switch", { name: "Show details" });
  await expect(group).toHaveAttribute("aria-checked", "true");
  await group.click();
  await details.click();
  await page.getByRole("radio", { name: "Level" }).check();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.locator(".reading-show-group")).toHaveCount(0);
  await load();
  await prefs();
  await expect(group).toHaveAttribute("aria-checked", "false");
  await expect(details).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("radio", { name: "Level" })).toBeChecked();
});
