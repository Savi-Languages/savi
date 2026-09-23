import initSqlJs from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import templateUrl from "./assets/anki-template.anki2?url";
import type { AnkiFileCard } from "../../../packages/ui/src/lib/ankiFileExport";
import { accountSubject } from "../../../packages/ui/src/lib/accountSubject";
import { api } from "@savi/ui";
import { createAnkiPackage } from "./ankiPackage";
import { nativeFileExport } from "./nativeFileExport";
let resources:
  | Promise<{
      SQL: Awaited<ReturnType<typeof initSqlJs>>;
      template: Uint8Array;
    }>
  | undefined;
function load() {
  return (resources ??= (async () => {
    const local =
      (globalThis as typeof globalThis & { CapacitorWebFetch?: typeof fetch })
        .CapacitorWebFetch ?? fetch;
    const [wasm, template] = await Promise.all(
      [wasmUrl, templateUrl].map(async (url) => {
        const r = await local.call(globalThis, url);
        if (!r.ok) throw Error("Anki export resources could not load.");
        return new Uint8Array(await r.arrayBuffer());
      }),
    );
    return { SQL: await initSqlJs({ wasmBinary: wasm }), template };
  })().catch((error) => {
    resources = undefined;
    throw error;
  }));
}
export async function nativeAnkiExport(card: AnkiFileCard): Promise<void> {
  const owner = accountSubject(api.token),
    { SQL, template } = await load();
  const bytes = await createAnkiPackage(card, SQL, template, owner);
  if (accountSubject(api.token) !== owner)
    throw Error("Account changed. Reopen this card.");
  await nativeFileExport({
    filename: "Savi-card.apkg",
    mime: "application/apkg",
    blob: new Blob([new Uint8Array(bytes)]),
  });
}
