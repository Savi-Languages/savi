import { openBookImport } from "../openBookImport";
import { test, expect } from "@playwright/test";
test.beforeEach(async ({ page }) => {
  await page.routeWebSocket(
    (url) => url.hostname === "127.0.0.1",
    (ws) => ws.close(),
  );
});
import path from "node:path";
import { readFile } from "node:fs/promises";
function textPdf() {
  const stream =
    "BT /F1 18 Tf 40 700 Td (A quiet morning. The rain stopped.) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << " +
      "/Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out);
  out += `xref\n0 6\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((n) => `${String(n).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out);
}
test("extracts a real PDF with the browser PDF worker", async ({ page }) => {
  await page.goto("/qa/reading.html");
  await openBookImport(page);
  await page.locator("input[type=file]").first().setInputFiles({
    name: "Morning.pdf",
    mimeType: "application/pdf",
    buffer: textPdf(),
  });
  await page.getByRole("button", { name: "Add to my library" }).click();
  await expect(
    page.getByRole("heading", { name: "Morning", exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("article", { name: "Book text" })).toContainText(
    "A quiet morning.",
  );
  await expect(
    page.getByRole("button", { name: "Play passage 1", exact: true }),
  ).toHaveCount(0);
});
test(
  "transcribes real Japanese audio locally using the downloaded Tiny " +
    "model",
  async ({ page }, info) => {
    test.skip(
      process.env.RUN_READING_MODEL_QA !== "1" ||
        info.project.name !== "desktop",
      "Opt-in model download",
    );
    test.setTimeout(240000);
    await page.routeWebSocket(
      (url) => url.hostname === "127.0.0.1",
      (ws) => ws.close(),
    );
    page.on("pageerror", (error) =>
      console.log("ASR page error:", error.message),
    );
    await page.goto("/qa/reading.html");
    await openBookImport(page);
    await page
      .locator("input[type=file]")
      .nth(1)
      .setInputFiles({
        name: "speech.m4a",
        mimeType: "audio/mp4",
        buffer: await readFile(
          path.resolve(
            info.config.rootDir,
            "../../mobile/public/qa-speech-ja.m4a",
          ),
        ),
      });
    await page.getByRole("button", { name: /Speech models/ }).click();
    await page.getByRole("radio", { name: /Tiny/ }).check();
    await page.getByRole("button", { name: "Return to audiobook" }).click();
    await page.getByRole("button", { name: "Transcribe and preview" }).click();
    await expect(
      page
        .getByRole("heading", { name: "Check the transcript" })
        .or(page.getByRole("alert")),
    ).toBeVisible({ timeout: 220000 });
    if (await page.getByRole("alert").count())
      throw Error(await page.getByRole("alert").innerText());
    await page
      .getByRole("button", { name: "Save reviewed transcript" })
      .click();
    await expect(
      page
        .getByRole("heading", { name: "speech", exact: true })
        .or(page.getByRole("alert")),
    ).toBeVisible({ timeout: 220000 });
    if (await page.getByRole("alert").count())
      throw Error(await page.getByRole("alert").innerText());
    const saved = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("savi.qa.reading.remote")!).find(
        (r: any) => r.document.title === "speech",
      ),
    );
    expect(
      saved.document.sentences.some((s: any) => /[\u3040-\u9fff]/.test(s.text)),
    ).toBe(true);
    expect(saved.document.sentences.some((s: any) => s.endMs > s.startMs)).toBe(
      true,
    );
  },
);
