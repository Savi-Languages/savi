import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  CLOUD_PATHS,
  DEV_CLOUD,
  assertDevOnly,
  buildArgs,
  deployArgs,
  ensureDevCloud,
  envFileToYaml,
  localBuild,
  parseArgs,
} from "./dev-remote.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(repoRoot, "scripts/dev-remote.mjs");
const noWindowsBash = process.platform === "win32" && "needs a POSIX bash";

function sh(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

/** A scratch repo laid out like this one, with one commit. */
function scratchRepo(t) {
  const cwd = mkdtempSync(join(tmpdir(), "dev-remote-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  sh(cwd, "init", "-q");
  sh(cwd, "config", "user.email", "test@example.com");
  sh(cwd, "config", "user.name", "test");
  for (const file of [
    "crates/savi-cloud/src/lib.rs",
    "crates/savi-core/src/lib.rs",
    "crates/savi-study/src/prompt.rs",
    "packages/ui/App.tsx",
    "Cargo.toml",
  ]) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), "one\n");
  }
  writeFileSync(join(cwd, ".gitignore"), "crates/savi-cloud/.env\n");
  writeFileSync(
    join(cwd, "crates/savi-cloud/.env"),
    "DATABASE_URL=postgres://real\nPORT=8080\n",
  );
  commit(cwd);
  return cwd;
}

function commit(cwd) {
  sh(cwd, "add", "-A");
  sh(cwd, "commit", "-qm", "change");
  return sh(cwd, "rev-parse", "HEAD");
}

/** A gcloud stand-in that records calls and "deploys" what it was given. */
function harness(cwd, deployed) {
  const state = { stamp: deployed, calls: [], envSeen: null };
  return {
    state,
    deps: {
      cwd,
      log: () => {},
      fetchStamp: async () => state.stamp,
      gcloud: async (args) => {
        assertDevOnly(args);
        state.calls.push(args);
        if (args[0] === "run") {
          const file = args[args.indexOf("--env-vars-file") + 1];
          state.envFile = file;
          state.envSeen = readFileSync(file, "utf8");
          state.envMode = statSync(file).mode & 0o777;
          state.stamp = args[args.indexOf("--image") + 1].split(":").pop();
        }
      },
    },
  };
}

test("--db is mandatory, and it is the only way to name the database", () => {
  assert.throws(() => parseArgs(["web"]), /--db is required/);
  assert.throws(() => parseArgs(["desktop"]), /--db is required/);
  assert.throws(() => parseArgs(["--db"]), /no app given/);
  assert.throws(() => parseArgs(["web", "--db", "--nope"]), /unknown argument/);
  assert.deepEqual(parseArgs(["web", "--db", "--no-sw"]), {
    app: "web",
    forward: ["--no-sw"],
  });
});

test(
  "without --db the command errors before gcloud or the app can run",
  { skip: noWindowsBash },
  (t) => {
    const bin = mkdtempSync(join(tmpdir(), "dev-remote-bin-"));
    t.after(() => rmSync(bin, { recursive: true, force: true }));
    const called = join(bin, "called");
    for (const tool of ["gcloud", "pnpm", "cargo"]) {
      writeFileSync(
        join(bin, tool),
        `#!/bin/sh\necho ${tool} >> "${called}"\n`,
      );
      chmodSync(join(bin, tool), 0o755);
    }
    const result = spawnSync(process.execPath, [SCRIPT, "web"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--db is required/);
    assert.equal(existsSync(called), false, "nothing may have been started");
  },
);

test("a matching commit deploys nothing", async (t) => {
  const cwd = scratchRepo(t);
  const { state, deps } = harness(cwd, sh(cwd, "rev-parse", "HEAD"));
  await ensureDevCloud(deps);
  assert.deepEqual(state.calls, []);
});

test("a commit outside the cloud code deploys nothing", async (t) => {
  const cwd = scratchRepo(t);
  const { state, deps } = harness(cwd, sh(cwd, "rev-parse", "HEAD"));
  writeFileSync(join(cwd, "packages/ui/App.tsx"), "two\n");
  commit(cwd);
  await ensureDevCloud(deps);
  assert.deepEqual(state.calls, []);
});

test("uncommitted UI edits deploy nothing either", async (t) => {
  const cwd = scratchRepo(t);
  const { state, deps } = harness(cwd, sh(cwd, "rev-parse", "HEAD"));
  writeFileSync(join(cwd, "packages/ui/App.tsx"), "two\n");
  writeFileSync(join(cwd, "packages/ui/New.tsx"), "new\n");
  await ensureDevCloud(deps);
  assert.deepEqual(state.calls, []);
});

for (const file of [
  "crates/savi-cloud/src/lib.rs",
  "crates/savi-core/src/lib.rs",
  "crates/savi-study/src/prompt.rs",
  "Cargo.toml",
]) {
  test(`a commit changing ${file} builds, then deploys`, async (t) => {
    const cwd = scratchRepo(t);
    const { state, deps } = harness(cwd, sh(cwd, "rev-parse", "HEAD"));
    writeFileSync(join(cwd, file), "two\n");
    const head = commit(cwd);
    await ensureDevCloud(deps);
    assert.deepEqual(
      state.calls.map((args) => args.slice(0, 2).join(" ")),
      ["builds submit", "run deploy"],
    );
    assert.equal(state.stamp, head);
  });
}

test("a dev cloud that does not answer gets deployed", async (t) => {
  const cwd = scratchRepo(t);
  const { state, deps } = harness(cwd, null);
  await ensureDevCloud(deps);
  assert.equal(state.stamp, sh(cwd, "rev-parse", "HEAD"));
});

test("a deployed commit this repo has never seen gets replaced", async (t) => {
  const cwd = scratchRepo(t);
  const { state, deps } = harness(cwd, "f".repeat(40));
  await ensureDevCloud(deps);
  assert.equal(state.calls.length, 2);
});

test("uncommitted study prompt edits deploy once, stamped", async (t) => {
  const file = "crates/savi-study/src/prompt.rs";
  const cwd = scratchRepo(t);
  const head = sh(cwd, "rev-parse", "HEAD");
  const { state, deps } = harness(cwd, head);
  writeFileSync(join(cwd, file), "two\n");
  await ensureDevCloud(deps);
  assert.match(state.stamp, new RegExp(`^${head}-dirty-[0-9a-f]{12}$`));
  assert.equal(state.calls.length, 2);

  // The same edits again: already there.
  await ensureDevCloud(deps);
  assert.equal(state.calls.length, 2);

  // A further edit is a different build.
  writeFileSync(join(cwd, file), "three\n");
  await ensureDevCloud(deps);
  assert.equal(state.calls.length, 4);

  // Back to the committed code: the dirty build must not linger.
  sh(cwd, "checkout", "--", file);
  await ensureDevCloud(deps);
  assert.equal(state.calls.length, 6);
  assert.equal(state.stamp, head);
});

test("a new, uncommitted cloud file counts as an edit", async (t) => {
  const cwd = scratchRepo(t);
  writeFileSync(join(cwd, "crates/savi-cloud/src/new.rs"), "one\n");
  const first = localBuild(cwd).dirty;
  assert.ok(first);
  writeFileSync(join(cwd, "crates/savi-cloud/src/new.rs"), "two\n");
  assert.notEqual(localBuild(cwd).dirty, first);
});

test("the gitignored .env never makes the tree look dirty", (t) => {
  const cwd = scratchRepo(t);
  assert.equal(localBuild(cwd).dirty, null);
});

test("the deploy gets the env file privately, then it is gone", async (t) => {
  const cwd = scratchRepo(t);
  const { state, deps } = harness(cwd, null);
  await ensureDevCloud(deps);
  assert.match(state.envSeen, /DATABASE_URL: "postgres:\/\/real"/);
  assert.doesNotMatch(state.envSeen, /PORT/);
  if (process.platform !== "win32") assert.equal(state.envMode, 0o600);
  assert.equal(existsSync(state.envFile), false);
});

test("a failed deploy still removes the env file and stops", async (t) => {
  const cwd = scratchRepo(t);
  const { deps } = harness(cwd, null);
  let envFile;
  await assert.rejects(
    ensureDevCloud({
      ...deps,
      gcloud: async (args) => {
        if (args[0] !== "run") return;
        envFile = args[args.indexOf("--env-vars-file") + 1];
        throw new Error("boom");
      },
    }),
    /boom/,
  );
  assert.equal(existsSync(envFile), false);
});

test("a failed build never reaches the deploy", async (t) => {
  const cwd = scratchRepo(t);
  const { deps } = harness(cwd, null);
  const calls = [];
  await assert.rejects(
    ensureDevCloud({
      ...deps,
      gcloud: async (args) => {
        calls.push(args[0]);
        throw new Error("boom");
      },
    }),
    /boom/,
  );
  assert.deepEqual(calls, ["builds"]);
});

test("a deploy the service does not then report is an error", async (t) => {
  const cwd = scratchRepo(t);
  await assert.rejects(
    ensureDevCloud({
      cwd,
      log: () => {},
      fetchStamp: async () => "f".repeat(40),
      gcloud: async () => {},
    }),
    /reports/,
  );
});

test("no .env fails before anything is built", async (t) => {
  const cwd = scratchRepo(t);
  rmSync(join(cwd, "crates/savi-cloud/.env"));
  const { state, deps } = harness(cwd, null);
  await assert.rejects(ensureDevCloud(deps), /crates\/savi-cloud\/\.env/);
  assert.deepEqual(state.calls, []);
});

test("an env with no database fails before anything is built", async (t) => {
  const cwd = scratchRepo(t);
  writeFileSync(join(cwd, "crates/savi-cloud/.env"), "SAVI_LOG=info\n");
  const { state, deps } = harness(cwd, null);
  await assert.rejects(ensureDevCloud(deps), /DATABASE_URL/);
  assert.deepEqual(state.calls, []);
});

test("env files parse the way the shell would read them", () => {
  const yaml = envFileToYaml(
    [
      "# a comment",
      "",
      "DATABASE_URL=postgres://u:p@h/d?x=1",
      'QUOTED="two words"',
      "SINGLE='it#stays'",
      "export EXPORTED=yes",
      "COMMENTED=value # note",
      "PORT=8080",
    ].join("\n"),
  );
  assert.equal(
    yaml,
    'DATABASE_URL: "postgres://u:p@h/d?x=1"\n' +
      'QUOTED: "two words"\n' +
      'SINGLE: "it#stays"\n' +
      'EXPORTED: "yes"\n' +
      'COMMENTED: "value"\n',
  );
});

test("the gcloud calls name only the dev service, region and image", () => {
  assert.equal(DEV_CLOUD.service, "savi-cloud-dev");
  assert.equal(DEV_CLOUD.region, "asia-southeast1");
  const build = buildArgs("abc123");
  const deploy = deployArgs("abc123", "/tmp/env.yaml");
  assertDevOnly(build);
  assertDevOnly(deploy);
  assert.deepEqual(deploy.slice(0, 3), ["run", "deploy", "savi-cloud-dev"]);
  assert.equal(deploy[deploy.indexOf("--region") + 1], "asia-southeast1");
  assert.equal(deploy[deploy.indexOf("--project") + 1], DEV_CLOUD.project);
  assert.equal(
    deploy[deploy.indexOf("--service-account") + 1],
    "savi-cloud-dev-runtime@savi-languages-prod.iam.gserviceaccount.com",
  );
  assert.equal(build[build.indexOf("--project") + 1], DEV_CLOUD.project);
  assert.equal(
    deploy[deploy.indexOf("--image") + 1],
    `${DEV_CLOUD.image}:abc123`,
  );
  assert.ok(build.some((arg) => arg.includes("/savi-cloud-dev:abc123,")));
  // Nothing in here may move traffic on, or even mention, another service.
  assert.doesNotMatch(deploy.join(" "), /savi-cloud(?!-dev)/);
  assert.doesNotMatch(build.join(" "), /savi-cloud(?!-dev)/);
});

test("the guard refuses anything aimed at production", () => {
  const refuse = (args) => assert.throws(() => assertDevOnly(args), /refusing/);
  // The production service, by name.
  refuse([
    "run",
    "deploy",
    "savi-cloud",
    "--service-account",
    DEV_CLOUD.runtimeAccount,
    "--region",
    "asia-southeast1",
  ]);
  // The dev name, in production's region.
  refuse(["run", "deploy", "savi-cloud-dev", "--region", "asia-northeast2"]);
  // The dev service, on a production image.
  refuse([
    "run",
    "deploy",
    "savi-cloud-dev",
    "--image",
    "x/savi/savi-cloud:latest",
    "--region",
    "asia-southeast1",
  ]);
  // A build that would push over production's image.
  refuse([
    "builds",
    "submit",
    "--substitutions",
    "_IMAGE=x/savi/savi-cloud:latest",
  ]);
  // The dev service with no account named, which means the default one.
  refuse(["run", "deploy", "savi-cloud-dev", "--region", "asia-southeast1"]);
  // The dev service, under some other account.
  refuse([
    "run",
    "deploy",
    "savi-cloud-dev",
    "--service-account",
    "503292349846-compute@developer.gserviceaccount.com",
    "--region",
    "asia-southeast1",
  ]);
  // Anything else gcloud can do.
  refuse(["run", "services", "update-traffic", "savi-cloud-dev"]);
  refuse(["run", "services", "delete", "savi-cloud-dev"]);
});

test("the cloud paths cover what the Dockerfile compiles", () => {
  for (const path of CLOUD_PATHS) {
    assert.ok(existsSync(join(repoRoot, path)), `${path} does not exist`);
  }
});

test("each backend has its command, wired to the right place", () => {
  const { scripts } = JSON.parse(
    readFileSync(join(repoRoot, "package.json"), "utf8"),
  );
  const prod = "https://savi.tianxiaocao.com";
  // dev:prod is what dev:remote used to be.
  assert.match(scripts["dev:prod:web"], new RegExp(`CLOUD_PROXY=${prod}`));
  assert.match(scripts["dev:prod:desktop"], new RegExp(`API_URL=${prod}`));
  // dev:local still goes straight to the local script.
  assert.match(scripts["dev:local:web"], /run-sh\.mjs scripts\/dev-local\.sh/);
  assert.match(scripts["dev:local:desktop"], /scripts\/dev-local\.sh desktop/);
  // dev:remote goes through the guarded script, and never names production.
  assert.match(scripts["dev:remote:web"], /dev-remote\.mjs web$/);
  assert.match(scripts["dev:remote:desktop"], /dev-remote\.mjs desktop$/);
  assert.doesNotMatch(scripts["dev:remote:web"], /tianxiaocao/);
  assert.doesNotMatch(scripts["dev:remote:desktop"], /tianxiaocao/);
});

/** Runs dev-local.sh with fakes for the tools, returning what they saw. */
function runDevLocal(t, args, env = {}) {
  const bin = mkdtempSync(join(tmpdir(), "dev-local-bin-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const seen = join(bin, "seen");
  const record =
    `#!/bin/sh\necho "$(basename "$0") $*" >> "${seen}"\n` +
    `env | grep -E '^(SAVI_CLOUD_PROXY|VITE_SAVI_API_URL|SAVI_CLOUD_URL|` +
    `VITE_POSTHOG_ENABLE_IN_DEV|SUPABASE_JWKS_URL)=' >> "${seen}"\n`;
  for (const tool of ["pnpm", "cargo"]) {
    writeFileSync(join(bin, tool), record);
    chmodSync(join(bin, tool), 0o755);
  }
  // Nothing answers, as with a cold dev cloud or no local cloud at all.
  writeFileSync(join(bin, "curl"), "#!/bin/sh\nexit 7\n");
  chmodSync(join(bin, "curl"), 0o755);
  const result = spawnSync(
    "bash",
    [join(repoRoot, "scripts/dev-local.sh"), ...args],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        ...env,
        PATH: `${bin}${delimiter}${process.env.PATH}`,
      },
    },
  );
  return {
    ...result,
    seen: existsSync(seen) ? readFileSync(seen, "utf8") : "",
  };
}

const URL_FLAG = `--cloud-url=${DEV_CLOUD.url}`;

test(
  "web reaches the dev cloud through the proxy, with no local cloud",
  { skip: noWindowsBash },
  (t) => {
    const run = runDevLocal(t, ["web", "--db", URL_FLAG, "--no-sw"]);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.seen, new RegExp(`SAVI_CLOUD_PROXY=${DEV_CLOUD.url}`));
    assert.match(run.seen, /pnpm --filter @savi\/web dev/);
    assert.match(run.seen, /VITE_POSTHOG_ENABLE_IN_DEV=1/);
    // A cold cloud that did not answer must not fall through to a local one.
    assert.doesNotMatch(run.seen, /cargo/);
  },
);

test(
  "desktop's webview and embedded daemon both reach the dev cloud",
  { skip: noWindowsBash },
  (t) => {
    const run = runDevLocal(t, ["desktop", "--db", URL_FLAG]);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.seen, new RegExp(`VITE_SAVI_API_URL=${DEV_CLOUD.url}`));
    assert.match(run.seen, new RegExp(`SAVI_CLOUD_URL=${DEV_CLOUD.url}`));
    assert.match(run.seen, /pnpm --filter @savi\/desktop tauri dev/);
    assert.doesNotMatch(run.seen, /cargo/);
  },
);

test(
  "the local script also refuses a remote cloud without --db",
  { skip: noWindowsBash },
  (t) => {
    const run = runDevLocal(t, ["web", URL_FLAG, "--no-sw"]);
    assert.equal(run.status, 1);
    assert.equal(run.seen, "");
  },
);

test(
  "plain dev:local still starts its own cloud on localhost",
  { skip: noWindowsBash },
  (t) => {
    // Stops at the wait for health: the fake cargo exits, which the script
    // reports. Reaching cargo at all is what this is checking.
    //
    // The URL comes from the environment because apps/.env is gitignored: this
    // passed on every machine that had the file and failed on CI, which does
    // not. Asserting the JWKS proves the value was used, not the file's.
    const run = runDevLocal(t, ["web", "--no-sw"], {
      VITE_SUPABASE_URL: "https://test.invalid",
    });
    assert.match(run.seen, /cargo run -p savi-cloud/);
    assert.match(
      run.seen,
      /SUPABASE_JWKS_URL=https:\/\/test\.invalid\/auth\/v1\//,
    );
    assert.doesNotMatch(run.seen, /SAVI_CLOUD_PROXY/);
  },
);
