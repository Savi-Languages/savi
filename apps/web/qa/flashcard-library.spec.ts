import { expect, test } from "@playwright/test";

test("flashcards fetch recordings only as their examples approach", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const paths: string[] = [];
    Object.assign(window, { flashcardRequests: paths });
    window.addEventListener("qa:review-request", (event) =>
      paths.push((event as CustomEvent<string>).detail),
    );
  });
  const requests = () => page.evaluate(() =>
    (window as Window & { flashcardRequests: string[] }).flashcardRequests
      .filter((url) => url.startsWith("/v2/episodes")),
  );
  await page.goto("/qa/?surface=menu&largeShelf&flashcardLibrary");
  await page.getByRole("button", { name: /^Flashcards/ }).click();
  const start = page.getByRole("button", { name: "Start", exact: true });
  await expect(start).toBeVisible();
  expect(await requests()).toEqual([]);
  await start.click();
  await expect(page.getByText("Recording 1 example.", { exact: true }))
    .toBeVisible();
  const ids = async () => (await requests())
    .filter((url) => url.startsWith("/v2/episodes?"))
    .map((url) => new URL(url, "http://localhost").searchParams.get("id"));
  await expect.poll(ids).toEqual(["flashcard-1", "flashcard-2"]);
  await page.getByRole("button", { name: "Show answer" }).click();
  await page.keyboard.press("3");
  await expect(page.getByText("Recording 2 example.", { exact: true }))
    .toBeVisible();
  await expect.poll(ids).toEqual(["flashcard-1", "flashcard-2", "flashcard-3"]);
  expect(await requests()).not.toContain("/v2/episodes");
});
