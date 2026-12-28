import { expect, test } from "@playwright/test";

test("shelf and Stats choices keep focus and route semantics", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/qa/reading.html?shows&library");
  const shelf = page.getByRole("group", { name: "Library", exact: true });
  const shows = shelf.getByRole("button", { name: "Shows" });
  const books = shelf.getByRole("button", { name: "Books" });
  await expect(shows).toHaveAttribute("aria-pressed", "true");
  expect(
    await shows.evaluate((el) => getComputedStyle(el, "::after").height),
  ).toBe("48px");
  const durations = await shows.evaluate((button) =>
    getComputedStyle(button).transitionDuration.split(","),
  );
  expect(durations.every((ms) => parseFloat(ms) === 0)).toBe(true);
  await shows.focus();
  await page.keyboard.press("Tab");
  await expect(books).toBeFocused();
  await expect(books).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await expect(books).toHaveAttribute("aria-pressed", "true");
  await shows.click();
  await page.getByRole("button", { name: "Show options" }).click();
  await page.getByLabel("Show language").selectOption("all");
  await expect(page).toHaveURL(/\/reading\/shows$/);
  await expect(shows).toHaveAttribute("aria-pressed", "true");

  const main = page.getByRole("navigation", { name: "Main" });
  await main.getByRole("button", { name: "Stats" }).click();
  const nav = page.getByRole("navigation", { name: "Stats sections" });
  const words = nav.getByRole("button", { name: "Vocabulary" });
  await words.click();
  await expect(words).toHaveAttribute("aria-current", "true");
  await page.getByRole("button", { name: "Browse all words" }).click();
  await expect(nav).toHaveCount(0);
  await page.getByRole("button", { name: "Back to word stats" }).click();
  await expect(words).toHaveAttribute("aria-current", "true");
});
