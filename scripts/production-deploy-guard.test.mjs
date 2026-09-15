import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyProductionDeployment } from './production-deploy-guard.mjs';

const sha = 'a'.repeat(40);
const repo = 'Savi-Languages/savi';
const env = {
  GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push',
  GITHUB_REF: 'refs/heads/main', GITHUB_SHA: sha, GITHUB_REPOSITORY: repo,
};
const pr = {
  number: 64, state: 'closed', merged_at: '2026-09-15T00:00:00Z',
  merge_commit_sha: sha, base: { ref: 'main', repo: { full_name: repo } },
};
function verify(overrides = {}) {
  const { prs = [[pr]], main = sha, head = sha, dirty = '', ...rest } = overrides;
  const commands = [];
  const run = (program, args) => {
    commands.push([program, ...args]);
    if (program === 'git') return args[0] === 'status' ? dirty : head;
    const endpoint = args.find(arg => arg.startsWith('repos/'));
    if (endpoint.endsWith('/git/ref/heads/main')) return JSON.stringify({ object: { sha: main } });
    if (endpoint.includes('/pulls?')) return JSON.stringify(prs);
    throw new Error(`Unexpected command: ${program} ${args.join(' ')}`);
  };
  const result = verifyProductionDeployment({ env, run, ...rest });
  return { result, commands };
}

test('permits the current main commit introduced by a merged PR', () => {
  assert.equal(verify().result.number, 64);
});
test('permits manual retry only on the current main commit', () => {
  assert.equal(verify({ env: { ...env, GITHUB_EVENT_NAME: 'workflow_dispatch' } }).result.number, 64);
});
test('finds the merged PR across paginated association results', () => {
  assert.equal(verify({ prs: [[{ ...pr, merged_at: null }], [pr]] }).result.number, 64);
});
for (const [name, patch] of Object.entries({
  'local CLI': { GITHUB_ACTIONS: undefined },
  'feature-branch manual run': { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/codex/native-mobile' },
  'pull request': { GITHUB_EVENT_NAME: 'pull_request' },
  'tag': { GITHUB_REF: 'refs/tags/v1.0.0' },
  'unexpected repository': { GITHUB_REPOSITORY: 'example/fork' },
  'missing SHA': { GITHUB_SHA: undefined },
})) {
  test(`rejects ${name} before any command runs`, () => {
    assert.throws(() => verify({ env: { ...env, ...patch }, run: () => assert.fail('must fail before commands') }), /Production deployment blocked/);
  });
}
test('rejects a checkout that differs from the workflow SHA', () => {
  assert.throws(() => verify({ head: 'b'.repeat(40) }), /checkout/);
});
test('rejects changed or untracked build inputs', () => {
  assert.throws(() => verify({ dirty: '?? injected.rs' }), /clean/);
});
test('rejects stale reruns once main has advanced', () => {
  assert.throws(() => verify({ main: 'b'.repeat(40) }), /current main/);
});
for (const [name, prs] of Object.entries({
  'direct push with no PR': [],
  'open PR': [[{ ...pr, state: 'open', merged_at: null }]],
  'closed but unmerged PR': [[{ ...pr, merged_at: null }]],
  'PR merged to another branch': [[{ ...pr, base: { ...pr.base, ref: 'develop' } }]],
  'PR merged to another repository': [[{ ...pr, base: { ref: 'main', repo: { full_name: 'example/fork' } } }]],
  'commit associated with a PR but not its merged result': [[{ ...pr, merge_commit_sha: 'b'.repeat(40) }]],
})) {
  test(`rejects ${name}`, () => {
    assert.throws(() => verify({ prs }), /merged PR/);
  });
}
test('fails closed when GitHub or git cannot provide evidence', () => {
  assert.throws(() => verify({ run: () => { throw new Error('unavailable'); } }), /unavailable/);
});
test('fails closed on malformed API output', () => {
  assert.throws(() => verify({ run: (program, args) => program === 'git' ? (args[0] === 'status' ? '' : sha) : 'invalid JSON' }));
});
