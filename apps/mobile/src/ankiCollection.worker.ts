import initSqlJs from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { readAnkiCollection } from "./ankiCollection";
self.onmessage = async (event: MessageEvent<ArrayBuffer>) => {
  try {
    const response = await fetch(wasmUrl);
    if (!response.ok) throw Error("Anki reader could not load");
    const SQL = await initSqlJs({ wasmBinary: await response.arrayBuffer() });
    self.postMessage({
      source: readAnkiCollection(new Uint8Array(event.data), SQL),
    });
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
