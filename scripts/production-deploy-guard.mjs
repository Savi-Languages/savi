import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const repository = 'Savi-Languages/savi';
const blocked = reason => { throw new Error(`Production deployment blocked: ${reason}`); };
const command = (program, args) => execFileSync(program, args, {
  encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
}).trim();

// A workflow guard, not an IAM boundary. Project Owners can bypass the workflow.
// Never turn missing GitHub evidence into permission to deploy.
export function verifyProductionDeployment({ env = process.env, run = command } = {}) {
  const sha = env.GITHUB_SHA;
  if (env.GITHUB_ACTIONS !== 'true') blocked('use the GitHub deployment workflow; local production deploys are prohibited');
  if (!['push', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME)) blocked('unsupported event');
  if (env.GITHUB_REF !== 'refs/heads/main') blocked('only refs/heads/main may deploy');
  if (env.GITHUB_REPOSITORY !== repository) blocked('unexpected repository');
  if (!/^[a-f0-9]{40}$/.test(sha ?? '')) blocked('missing or invalid commit SHA');
  if (run('git', ['rev-parse', 'HEAD']) !== sha) blocked('checkout does not match the workflow SHA');
  if (run('git', ['status', '--porcelain', '--untracked-files=all'])) blocked('checkout must be clean');

  const api = (endpoint, flags = []) => JSON.parse(run('gh', [
    'api', '--hostname', 'github.com', '-H', 'Accept: application/vnd.github+json',
    ...flags, `repos/${repository}/${endpoint}`,
  ]));
  const currentMain = api('git/ref/heads/main').object?.sha;
  if (currentMain !== sha) blocked('commit is not the current main tip; rerun from current main');
  const pages = api(`commits/${sha}/pulls?per_page=100`, ['--paginate', '--slurp']);
  const merged = pages.flat().find(pr =>
    pr.state === 'closed' && pr.merged_at && pr.merge_commit_sha === sha &&
    pr.base?.ref === 'main' && pr.base?.repo?.full_name === repository,
  );
  if (!merged) blocked('commit must be the result of a merged PR into main');
  return merged;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const pr = verifyProductionDeployment();
    console.log(`Production source verified: ${process.env.GITHUB_SHA}, merged PR #${pr.number}.`);
  } catch (error) {
    // Do not dump command stderr or credential material on a failed lookup.
    console.error(error.message.startsWith('Production deployment blocked:')
      ? error.message : 'Production deployment blocked: could not verify GitHub/git evidence.');
    process.exitCode = 1;
  }
}
