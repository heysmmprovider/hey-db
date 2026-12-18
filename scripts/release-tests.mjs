import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { developerIdentity, nextVersion, notarizeInstaller, planVersion, privateBuildFlags, publishInstaller } from './release.mjs';

test('release builds remap local paths and preserve existing Rust flags', () => {
  assert.deepEqual(privateBuildFlags({ RUSTFLAGS: '-C debuginfo=0' }, '/Users/example'), {
    RUSTFLAGS: '-C debuginfo=0 --remap-path-prefix=/Users/example=/builder',
  });
  assert.deepEqual(privateBuildFlags({ CARGO_ENCODED_RUSTFLAGS: '-C\x1fdebuginfo=0' }, '/Users/Example User'), {
    CARGO_ENCODED_RUSTFLAGS: '-C\x1fdebuginfo=0\x1f--remap-path-prefix=/Users/Example User=/builder',
  });
});

test('notarized builds require an unambiguous Developer ID Application identity', () => {
  const first = 'Developer ID Application: Example (123ABC456D)';
  const list = `1) A "${first}"\n2) B "Apple Development: Example (123ABC456D)"`;
  const two = `${list}\n3) C "Developer ID Application: Other (789ABC123D)"`;
  const expected = { name: first, team: '123ABC456D' };
  assert.deepEqual(developerIdentity(list), expected);
  assert.deepEqual(developerIdentity(two, first), expected);
  assert.throws(() => developerIdentity(two), /Choose one/);
  assert.throws(() => developerIdentity('0 valid identities found'), /Choose one/);
  assert.throws(() => developerIdentity(list, '-'), /Choose one/);
  assert.throws(() => developerIdentity(list, 'Developer ID Application: Other (789ABC123D)'), /Choose one/);
});

const artifacts = { app: 'hey db.app', dmg: 'hey db.dmg', team: '123ABC456D', profile: 'test-notary' };

test('notarization checks the app and DMG before submitting, then verifies the ticket and Gatekeeper', async () => {
  const calls = [];
  await notarizeInstaller(async (command, args) => {
    calls.push([command, ...args]);
    if (args[1] === 'submit') return JSON.stringify({ status: 'Accepted', id: 'test' });
  }, artifacts);
  assert.deepEqual(calls.map(call => call[0]), ['codesign', 'codesign', 'xcrun', 'xcrun', 'xcrun', 'codesign', 'spctl', 'spctl']);
  assert.ok(calls[0].some(arg => arg.includes(artifacts.team)));
  assert.equal(calls[0].at(-1), artifacts.app);
  assert.equal(calls[1].at(-1), artifacts.dmg);
  assert.deepEqual(calls[2], ['xcrun', 'notarytool', 'submit', artifacts.dmg, '--keychain-profile', artifacts.profile, '--wait', '--output-format', 'json']);
  assert.deepEqual(calls[3], ['xcrun', 'stapler', 'staple', artifacts.dmg]);
  assert.deepEqual(calls[4], ['xcrun', 'stapler', 'validate', artifacts.dmg]);
  assert.equal(calls[6].at(-1), artifacts.dmg);
  assert.equal(calls[7].at(-1), artifacts.app);
});

test('invalid signatures, rejected submissions and failed verification stop the release', async () => {
  const rejected = [];
  await assert.rejects(notarizeInstaller(async (command, args) => {
    rejected.push(command);
    if (args[1] === 'submit') return JSON.stringify({ status: 'Invalid', id: 'test' });
  }, artifacts), /Invalid/);
  assert.deepEqual(rejected, ['codesign', 'codesign', 'xcrun']);
  for (const failed of ['codesign', 'validate', 'spctl']) {
    const calls = [];
    await assert.rejects(notarizeInstaller(async (command, args) => {
      calls.push(command);
      if (command === failed || args[1] === failed) throw new Error('check failed');
      if (args[1] === 'submit') return JSON.stringify({ status: 'Accepted', id: 'test' });
    }, artifacts), /check failed/);
    if (failed === 'codesign') assert.deepEqual(calls, ['codesign']);
    if (failed === 'validate') assert.ok(!calls.includes('spctl'));
  }
});

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'heydb-release-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'src-tauri'));
  const files = {
    'package.json': JSON.stringify({ name: 'hey-db', version: '0.1.1', scripts: { test: 'vitest run' } }),
    'package-lock.json': JSON.stringify({ version: '0.1.1', packages: { '': { version: '0.1.1' }, 'node_modules/example': { version: '0.1.1' } } }),
    'src-tauri/tauri.conf.json': JSON.stringify({ version: '0.1.1', identifier: 'app.heydb.desktop' }),
    'src-tauri/Cargo.toml': '[package]\nname = "hey-db"\nversion = "0.1.1"\n\n[dependencies]\nexample = "0.1.1"\n',
    'src-tauri/Cargo.lock': '# lockfile\nversion = 4\n\n[[package]]\nname = "example"\nversion = "0.1.1"\n\n[[package]]\nname = "hey-db"\nversion = "0.1.1"\n',
  };
  for (const [name, text] of Object.entries(files)) await writeFile(join(directory, name), text);
  return directory;
}

test('chooses the next patch, accepts explicit versions and permits a rebuild', () => {
  assert.equal(nextVersion('0.1.1'), '0.1.2');
  assert.equal(nextVersion('0.1.9'), '0.1.10');
  assert.equal(nextVersion('0.1.1', '0.1.1'), '0.1.1');
  assert.equal(nextVersion('0.1.9', '1.0.0'), '1.0.0');
});

test('rejects downgrades, nonstandard versions, and command-like inputs', () => {
  for (const version of ['0.1.0', '0.0.9', 'v0.1.2', '0.01.2', '0.1.2-beta', '--help', '0.1.2; echo invalid', '999999999999999999999.0.0']) {
    assert.throws(() => nextVersion('0.1.1', version), undefined, version);
  }
});

test('plans consistent metadata updates without changing dependency versions or writing files', async t => {
  const directory = await fixture(t);
  const plan = await planVersion(directory, '0.1.2');
  assert.equal(plan.version, '0.1.2');
  assert.equal(JSON.parse(plan.updates.get('package.json')).version, '0.1.2');
  const lock = JSON.parse(plan.updates.get('package-lock.json'));
  assert.equal(lock.version, '0.1.2');
  assert.equal(lock.packages[''].version, '0.1.2');
  assert.equal(lock.packages['node_modules/example'].version, '0.1.1');
  assert.equal(JSON.parse(plan.updates.get('src-tauri/tauri.conf.json')).version, '0.1.2');
  assert.match(plan.updates.get('src-tauri/Cargo.toml'), /name = "hey-db"\nversion = "0.1.2"/);
  assert.match(plan.updates.get('src-tauri/Cargo.toml'), /example = "0.1.1"/);
  assert.match(plan.updates.get('src-tauri/Cargo.lock'), /name = "hey-db"\nversion = "0.1.2"/);
  assert.match(plan.updates.get('src-tauri/Cargo.lock'), /name = "example"\nversion = "0.1.1"/);
  for (const [name, original] of plan.originals) assert.equal(await readFile(join(directory, name), 'utf8'), original);
});

test('refuses inconsistent version files before modifying anything', async t => {
  const directory = await fixture(t);
  await writeFile(join(directory, 'src-tauri/Cargo.toml'), '[package]\nname = "hey-db"\nversion = "0.1.0"\n');
  await assert.rejects(planVersion(directory, '0.1.2'), /Cargo app versions/);
  assert.equal(JSON.parse(await readFile(join(directory, 'package.json'))).version, '0.1.1');
});

test('replaces the stable filename and checksum together while preserving historical installers', async t => {
  const directory = await fixture(t);
  const downloads = join(directory, 'downloads');
  await mkdir(downloads);
  await writeFile(join(downloads, 'hey-db-macos-arm64.dmg'), 'previous installer');
  await writeFile(join(downloads, 'SHA256SUMS'), 'previous checksum');
  await writeFile(join(downloads, 'hey-db-0.1.0-macos-arm64.dmg'), 'historical installer');
  const source = join(directory, 'new.dmg');
  await writeFile(source, 'new installer bytes');
  await publishInstaller(source, downloads);
  const published = await readFile(join(downloads, 'hey-db-macos-arm64.dmg'));
  assert.equal(published.toString(), 'new installer bytes');
  assert.equal(await readFile(join(downloads, 'SHA256SUMS'), 'utf8'), `${createHash('sha256').update(published).digest('hex')}  hey-db-macos-arm64.dmg\n`);
  assert.equal(await readFile(join(downloads, 'hey-db-0.1.0-macos-arm64.dmg'), 'utf8'), 'historical installer');
  assert.deepEqual((await readdir(downloads)).sort(), ['SHA256SUMS', 'hey-db-0.1.0-macos-arm64.dmg', 'hey-db-macos-arm64.dmg']);
});

test('preserves the existing download and checksum if the build output is missing or empty', async t => {
  const directory = await fixture(t);
  const downloads = join(directory, 'downloads');
  await mkdir(downloads);
  await writeFile(join(downloads, 'hey-db-macos-arm64.dmg'), 'previous installer');
  await writeFile(join(downloads, 'SHA256SUMS'), 'previous checksum');
  await assert.rejects(publishInstaller(join(directory, 'missing.dmg'), downloads));
  await writeFile(join(directory, 'empty.dmg'), '');
  await assert.rejects(publishInstaller(join(directory, 'empty.dmg'), downloads), /nonempty/);
  assert.equal(await readFile(join(downloads, 'hey-db-macos-arm64.dmg'), 'utf8'), 'previous installer');
  assert.equal(await readFile(join(downloads, 'SHA256SUMS'), 'utf8'), 'previous checksum');
});
