import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gitEnvironment } from './git-env.ts';

const [destination, expiry = new Date(Date.now() + 7 * 86_400_000).toISOString()] = process.argv.slice(2);
if (!destination || process.argv.length > 4 || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(expiry)
  || !Number.isFinite(Date.parse(expiry)) || new Date(expiry).toISOString() !== expiry) {
  throw new Error('Usage: npm run fixture -- <new-directory> [YYYY-MM-DDTHH:mm:ss.sssZ]');
}

const directory = resolve(destination);
const project = resolve(import.meta.dirname, '..');
const gitEnv = gitEnvironment();
for (const [variable, field] of [['GIT_AUTHOR_NAME', 'user.name'], ['GIT_AUTHOR_EMAIL', 'user.email']] as const) {
  gitEnv[variable] ||= execFileSync('git', ['-C', project, 'config', '--get', field], { env: gitEnv, encoding: 'utf-8' }).trim();
}
gitEnv.GIT_COMMITTER_NAME ||= gitEnv.GIT_AUTHOR_NAME;
gitEnv.GIT_COMMITTER_EMAIL ||= gitEnv.GIT_AUTHOR_EMAIL;
mkdirSync(directory);
function git(...args: string[]) {
  return execFileSync('git', ['-C', directory, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args],
    { env: gitEnv, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
const config = JSON.parse(readFileSync(join(project, 'fixtures', 'billing.json'), 'utf-8'));
const configPath = 'config/billing.json';
function save(path: string, data: unknown) {
  writeFileSync(join(directory, path), JSON.stringify(data, null, 2) + '\n');
}
function commit(message: string) {
  git('add', '-Af');
  git('commit', '-m', message);
  return git('rev-parse', 'HEAD');
}

git('init', '--initial-branch=main', '--template=');
mkdirSync(join(directory, 'config'));
save(configPath, config);
const parent = commit('Seed billing config');
git('branch', 'release/current');
git('branch', 'release/legacy');
git('switch', '-c', 'release/stable');
mkdirSync(join(directory, 'archive'));
renameSync(join(directory, configPath), join(directory, 'archive', 'billing.json'));
commit('Archive the stable config without replacing the live path');
git('switch', 'main');
save(configPath, { ...config, refund: { ...config.refund, scale: 2 } });
const fix = commit('Set refund precision to two decimal places');
mkdirSync(join(directory, '.monicker'));
save('.monicker/policy.json', {
  schemaVersion: 1, fixCommit: fix, configPath, branches: ['release/current', 'release/legacy', 'release/stable'],
  exceptions: [{ branch: 'release/legacy', pointer: '/refund/scale', expectedValue: 0, owner: 'Billing',
    reason: 'Legacy client still expects integer refunds', expiresAt: expiry }],
});
const policy = commit('Declare release branch refund precision policy');
console.log(JSON.stringify({ directory, policy, fix, parent, expiresAt: expiry }, null, 2));
