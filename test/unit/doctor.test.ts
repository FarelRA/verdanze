import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { formatReport, nodeCheck, xvfbCheck } from '../../src/doctor.js';

test('doctor: node and xvfb checks', () => {
  assert.equal(nodeCheck('20.11.0', '>=18.0.0').status, 'ok');
  const old = nodeCheck('16.20.0', '>=18.0.0');
  assert.equal(old.status, 'fail');
  assert.ok(old.fix?.includes('18'));
  assert.equal(xvfbCheck('darwin', {}).status, 'skip');
  assert.equal(xvfbCheck('linux', { PATH: '' }).status, 'fail');
  assert.ok(xvfbCheck('linux', { PATH: '' }).fix?.includes('xvfb'));
});

test('doctor: report shows fixes and counts failures', () => {
  const out = formatReport([
    { label: 'Node.js', status: 'ok', detail: 'v20' },
    { label: 'Display', status: 'fail', detail: 'none', fix: 'use xvfb-run' },
  ]);
  assert.ok(out.includes('✗ Display'));
  assert.ok(out.includes('    use xvfb-run'));
  assert.ok(out.endsWith('1 problem(s) found.'));
});

test('xvfbCheck: ok when an Xvfb executable is on PATH', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'verdanze-xvfb-test-'));
  try {
    writeFileSync(path.join(dir, 'Xvfb'), '');
    chmodSync(path.join(dir, 'Xvfb'), 0o755);
    assert.equal(xvfbCheck('linux', { PATH: dir }).status, 'ok');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

