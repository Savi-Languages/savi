import { afterEach, it, expect } from "vitest";
import {
  requestAnkiCollection,
  getAnkiImportRequest,
  finishAnkiImport,
  cancelAnkiImport,
} from "./ankiImportRequest";
afterEach(() => cancelAnkiImport());
it("resolves only the active explicitly confirmed import", async () => {
  const pending = requestAnkiCollection("fixture-token"),
    id = getAnkiImportRequest()!.id;
  await expect(requestAnkiCollection("another-fixture")).rejects.toThrow(
    "already open",
  );
  const source = { notes: [], observedAtMs: 1000 };
  finishAnkiImport(id, source);
  await expect(pending).resolves.toEqual(source);
  expect(getAnkiImportRequest()).toBeNull();
});
it(
  "account cleanup cancels a pending import and late file completion " +
    "cannot reopen it",
  async () => {
    const pending = requestAnkiCollection("fixture-token"),
      id = getAnkiImportRequest()!.id;
    cancelAnkiImport();
    await expect(pending).rejects.toThrow("cancelled");
    expect(() =>
      finishAnkiImport(id, { notes: [], observedAtMs: 1000 }),
    ).toThrow("expired");
  },
);
