import { expect, test } from "@playwright/test";
import { blockExternalRequests } from "./review.testFixtures";

test.beforeEach(blockExternalRequests);
for (const theme of ["light", "dark"] as const) {
  test(
    "recorded line and Japanese dictionary in " + theme,
    async ({ page }, info) => {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await page.addInitScript(
        (value) => localStorage.setItem("soak.appearance", value),
        theme,
      );
      await page.goto("/qa/?winterCard&discover");
      const button = (name: string | RegExp) =>
        page.getByRole("button", { name, exact: typeof name === "string" });
      await button("海辺の手紙").press("Enter");
      await button(/^Review 海辺の手紙/).press("Enter");
      const shot = async (name: string) => {
        await expect(page.locator("main")).toBeVisible();
        expect(
          await page
            .locator("main")
            .evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThanOrEqual(1);
        await page.screenshot({
          path: info.outputPath(name + ".png"),
          animations: "disabled",
        });
      };
      await expect(button("Show answer")).toBeInViewport();
      await shot("front");
      await button("Show answer").press("Enter");
      const line = page.getByLabel("Sentence meaning", { exact: true });
      await expect(line).toContainText("Winter mornings");
      await expect(page.getByText("さむい", { exact: true })).toBeVisible();
      await expect(button("Look up 寒い")).toHaveAttribute(
        "data-focus",
        "true",
      );
      await expect(page.getByText("cold (e.g. weather)")).toHaveCount(1);
      await expect(page.getByText("カン", { exact: true })).toBeVisible();
      await expect(button("I remembered it")).toBeInViewport();
      await shot("answer");
      const toggle = button("Card details");
      await toggle.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Card details" });
      await expect(dialog.getByLabel("Sentence meaning")).toContainText(
        "Winter mornings",
      );
      await expect(dialog.getByText(/uninteresting/)).toBeVisible();
      await expect(dialog.getByText("い-adjective")).toHaveCount(2);
      await expect(dialog.getByText("adj-i")).toHaveCount(0);
      await expect(dialog.getByText("カン", { exact: true })).toBeVisible();
      await expect(
        dialog.getByRole("button", { name: "Ask a follow-up" }),
      ).toBeInViewport();
      await shot("details");
      await dialog.getByRole("button", { name: "Play sentence" }).click();
      await expect(
        dialog.getByRole("button", { name: "Pause sentence" }),
      ).toBeVisible({ timeout: 15_000 });
      await button("Pause sentence").click();
      await expect(button("Resume sentence")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(toggle).toBeFocused();
      await expect(button("Resume audio")).toBeVisible();
    },
  );
}
