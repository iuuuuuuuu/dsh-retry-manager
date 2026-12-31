import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { load, requireDsh } from './test-host.mjs';

const { evaluatePluginCompatibility, getDshRuntimeVersion } = await load('dsh-app-boot');
// Check ordinary peer matching too: unlike DSH, it excludes unmentioned prerelease tuples.
const { satisfies } = createRequire(requireDsh.resolve('@deepseek-ai/dsh-app-boot'))('semver');
const peer = '@deepseek-ai/dsh-llm-retry';
const source = process.env.RETRY_PLUGIN_ROOT
  ? resolve(process.env.RETRY_PLUGIN_ROOT, 'package.json')
  : new URL('../package.json', import.meta.url);
const manifest = JSON.parse(await readFile(source, 'utf8'));
const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));
const root = lock.packages[''];
const range = manifest.engines.dsh;

for (const version of ['0.4.0-rc.2', '0.4.0', '0.4.1-alpha.1', '0.4.1-alpha.2', '0.4.1', '0.4.2']) {
  assert.equal(evaluatePluginCompatibility(manifest, {}, version), undefined, `DSH rejected ${version}`);
  assert.ok(satisfies(version, manifest.peerDependencies[peer]), `peer rejected ${version}`);
}
console.log('PASS both desktop channels and 0.4 patches pass DSH and peer checks');

for (const version of ['0.3.0', '0.4.0-rc.1', '0.5.0-0', '0.5.0-alpha.1', '0.5.0']) {
  const issue = evaluatePluginCompatibility(manifest, {}, version);
  assert.deepEqual(issue?.requirements, { 'engines.dsh': range }, `DSH accepted ${version}`);
  assert.equal(satisfies(version, manifest.peerDependencies[peer]), false, `peer accepted ${version}`);
}
console.log('PASS unsupported hosts including the next minor prerelease are rejected');

assert.equal(lock.version, manifest.version);
assert.equal(root.version, manifest.version);
assert.deepEqual(root.engines, manifest.engines);
assert.deepEqual(root.peerDependencies, manifest.peerDependencies);
assert.equal(manifest.peerDependencies[peer], range);
assert.equal(requireDsh(peer + '/package.json').version, getDshRuntimeVersion());
assert.equal(evaluatePluginCompatibility(manifest), undefined);
console.log(`PASS manifest, lockfile and official executor agree on DSH ${getDshRuntimeVersion()}`);
