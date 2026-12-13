import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { runCli, useStub } from './harness.js';

test('cli subprocesses: help, version, unknown, install, doctor, login', { timeout: 120000 }, async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'verdanze-cli-test-'));
  const baseEnv = { HOME: home, NODE_OPTIONS: `--import ${useStub}` };
  try {
    const help = await runCli(['--help'], baseEnv);
    assert.equal(help.code, 0, `stdout: ${help.stdout}\nstderr: ${help.stderr}`);
    assert.ok(help.stdout.includes('Usage:'));

    const version = await runCli(['--version'], baseEnv);
    assert.equal(version.code, 0);
    assert.match(version.stdout, /^\d+\.\d+\.\d+/);

    const unknown = await runCli(['bogus'], baseEnv);
    assert.equal(unknown.code, 2);
    assert.ok(unknown.stderr.includes('Unknown command'));

    const installed = await runCli(['install'], {
      ...baseEnv,
      FAKE_INSTALLED_JSON: JSON.stringify([
        { version: { version: '159.0', build: 'beta.46' }, path: '/fake/camoucat', isActive: true },
      ]),
    });
    assert.equal(installed.code, 0);
    assert.ok(installed.stdout.includes('already installed'));

    const fresh = await runCli(['install'], { ...baseEnv, FAKE_INSTALLED_JSON: '[]' });
    assert.equal(fresh.code, 0);
    assert.ok(fresh.stdout.includes('Camoucat installed'));

    const doctorHome = mkdtempSync(path.join(os.tmpdir(), 'verdanze-doctor-test-'));
    try {
      const doctor = await runCli(['doctor'], { HOME: doctorHome });
      assert.equal(doctor.code, 1);
      assert.ok(doctor.stdout.includes('browser not downloaded yet'));
      mkdirSync(path.join(doctorHome, '.verdanze', 'firefox-profile'), { recursive: true });
      const doctorLogin = await runCli(['doctor', '--login'], {
        HOME: doctorHome,
        NODE_OPTIONS: `--import ${useStub}`,
        FAKE_INSTALLED_JSON: JSON.stringify([
          { version: { version: '159.0', build: 'beta.46' }, path: '/fake/camoucat', isActive: true },
        ]),
        FAKE_COOKIES_JSON: JSON.stringify([{ name: '_UUID_CAS_', value: '123456' }]),
      });
      assert.equal(doctorLogin.code, 0);
      assert.ok(doctorLogin.stdout.includes('signed in'));
    } finally {
      rmSync(doctorHome, { recursive: true, force: true });
    }

    // login: not detected yet (prompt answered, still no _UUID_CAS_ cookie)
    const loginHome = mkdtempSync(path.join(os.tmpdir(), 'verdanze-login-test-'));
    try {
      const notYet = await runCli(['login'], { HOME: loginHome, NODE_OPTIONS: `--import ${useStub}` }, '\n');
      assert.equal(notYet.code, 0, `stdout: ${notYet.stdout}\nstderr: ${notYet.stderr}`);
      assert.ok(notYet.stdout.includes('Could not detect'));
      const already = await runCli(['login'], {
        HOME: loginHome,
        NODE_OPTIONS: `--import ${useStub}`,
        FAKE_COOKIES_JSON: JSON.stringify([{ name: '_UUID_CAS_', value: '123456' }]),
      });
      assert.equal(already.code, 0);
      assert.ok(already.stdout.includes('already logged in'));
      // profile held by a live pid: login must refuse
      const profile = path.join(loginHome, '.verdanze', 'firefox-profile');
      mkdirSync(profile, { recursive: true });
      symlinkSync(`127.0.1.1:+${process.pid}`, path.join(profile, 'lock'));
      const locked = await runCli(['login'], { HOME: loginHome, NODE_OPTIONS: `--import ${useStub}` });
      assert.equal(locked.code, 1);
      assert.ok(locked.stderr.includes('already in use'));
    } finally {
      rmSync(loginHome, { recursive: true, force: true });
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
