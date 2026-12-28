import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";

const shared = new URL("../../packages/shared/", import.meta.url);
const ts = createRequire(new URL("package.json", shared))("typescript");
const file = fileURLToPath(new URL("src/wire-check.ts", shared));
const fixture = new URL("../../crates/savi-core/tests/wire.json", shared);

// Compile as a literal so extra keys, discriminants and optional/null fields
// are checked even though importing JSON directly would widen its strings.
function errors(data) {
  const options = {
    skipLibCheck: true,
    strict: true,
    noEmit: true,
    types: [],
    target: ts.ScriptTarget.ES2022,
  };
  const host = ts.createCompilerHost(options);
  const read = host.readFile;
  const text =
    'import type {EventBatch,PushResponse} from "./index";\n' +
    "const wire: {batch: EventBatch; response: PushResponse} = " +
    JSON.stringify(data);
  host.readFile = (p) => (p === file.replaceAll("\\", "/") ? text : read(p));
  const program = ts.createProgram([file], options, host);
  return ts
    .getPreEmitDiagnostics(program)
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}
test("sync fixture matches strict TypeScript and rejects wire drift", () => {
  const data = JSON.parse(readFileSync(fixture, "utf8"));
  assert.deepEqual(errors(data), []);
  data.response.max_seq = data.response.maxSeq;
  data.batch.actions[0].kind = "unknown";
  assert.ok(errors(data).length >= 2);
});
