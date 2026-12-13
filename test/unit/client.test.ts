import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  checkVerdanzeJson,
  collectedJson,
  requireLogin,
  VerdanzeAPIError,
  VerdanzeAuthRequiredError,
  verdanzeCapture,
} from '../../src/api/client.js';
import type { CollectedResponse } from '../../src/browser/capture.js';
import { cached } from '../../src/utils/cache.js';
import { NotedError, ToolError, withErrorHandling } from '../../src/utils/errors.js';
import { loggedIn, loggedOut } from '../helpers/fixtures.js';

test('cached: answers a repeat within the TTL without running again', async () => {
  let runs = 0;
  const run = () => cached(['unit', 'repeat'], async () => `run ${++runs}`);
  assert.equal(await run(), 'run 1');
  assert.equal(await run(), 'run 1');
});

test('cached: different key parts do not share an answer', async () => {
  assert.equal(await cached(['unit', 'a', 1], async () => 'one'), 'one');
  assert.equal(await cached(['unit', 'a', 2], async () => 'two'), 'two');
});

test('cached: an expired answer is recomputed', async () => {
  let runs = 0;
  const run = () => cached(['unit', 'expired'], async () => `run ${++runs}`, -1);
  await run();
  assert.equal(await run(), 'run 2');
});

test('cached: a failure is not remembered', async () => {
  const key = ['unit', 'failure'];
  await assert.rejects(() => cached(key, () => Promise.reject(new Error('boom'))));
  assert.equal(await cached(key, async () => 'recovered'), 'recovered');
});

test('verdanzeCapture: a timeout surfaces as a browser error after one capture', async () => {
  let calls = 0;
  const alwaysTimesOut = async () => {
    calls++;
    throw new Error('Timeout 30000ms exceeded');
  };
  await assert.rejects(
    () =>
      verdanzeCapture('https://x', 'SearchProductV5Query', {
        capture: alwaysTimesOut,
        checkLogin: loggedIn,
      }),
    (e: Error) =>
      e instanceof VerdanzeAPIError &&
      !(e instanceof VerdanzeAuthRequiredError) &&
      /Browser error loading SearchProductV5Query: Timeout 30000ms exceeded/.test(e.message),
  );
  assert.equal(calls, 1, 'one attempt only: never replayed, never mislabelled as signed out');
});

test('verdanzeCapture: a Tokopedia error envelope is an API error, not retried', async () => {
  let calls = 0;
  const notFound = async () => {
    calls++;
    return { error: 266900002, error_msg: 'item not found' };
  };
  await assert.rejects(
    () => verdanzeCapture('https://x', 'pdp/get_pc', { capture: notFound, checkLogin: loggedIn }),
    (e: Error) => e instanceof VerdanzeAPIError && /266900002: item not found/.test(e.message),
  );
  assert.equal(calls, 1);
});

test('checkVerdanzeJson: the anti-bot code means "log in" only when signed out', async () => {
  await checkVerdanzeJson({ error: 0 }, 'x', loggedOut);
  await checkVerdanzeJson(null, 'x', loggedOut);
  await assert.rejects(
    () => checkVerdanzeJson({ error: 90309999 }, 'x', loggedOut),
    VerdanzeAuthRequiredError,
  );
  // Signed in, the gate wants a captcha: a login prompt would send the user in a circle.
  await assert.rejects(
    () => checkVerdanzeJson({ error: 90309999 }, 'x', loggedIn),
    (e: Error) => !(e instanceof VerdanzeAuthRequiredError) && /captcha/i.test(e.message),
  );
});

test('collectedJson: finds a collected response and applies the same error check', async () => {
  const got = [
    { url: 'https://x/api/v4/pdp/get_pc?a=1', postData: '', json: { data: 1 } },
    { url: 'https://x/api/v4/cart/get', postData: '', json: { error: 5, error_msg: 'nope' } },
  ];
  assert.deepEqual(await collectedJson(got, 'pdp/get_pc'), { data: 1 });
  assert.equal(await collectedJson(got, 'shop/get_shop_tab'), undefined);
  await assert.rejects(() => collectedJson(got, 'cart/get'), /Tokopedia API error for cart\/get: error 5: nope/);
});

test('collectedJson: picks by a test on the response, and can insist that one arrived', async () => {
  const got = [
    { url: 'https://x/api/v4/recommend?p=1', postData: '{"catid":1}', json: { n: 1 } },
    { url: 'https://x/api/v4/recommend?p=2', postData: '{"catid":2}', json: { n: 2 } },
    { url: 'https://x/api/v4/recommend?p=3', postData: '{"catid":3}', json: { error: 7 } },
  ];
  const forCat = (id: number) => (c: CollectedResponse) => c.postData.includes(`"catid":${id}`);
  assert.deepEqual(await collectedJson(got, forCat(2)), { n: 2 });
  await assert.rejects(
    () => collectedJson(got, forCat(3)),
    /Tokopedia API error for \/api\/v4\/recommend: error 7/,
  );
  const missing = new ToolError('The feed did not load.');
  await assert.rejects(() => collectedJson(got, forCat(9), { orThrow: missing }), missing);
  assert.equal(await collectedJson(got, forCat(9)), undefined);
});

test('withErrorHandling: text on success, an isError result on a throw', async () => {
  assert.deepEqual(await withErrorHandling(async () => 'ok'), {
    content: [{ type: 'text', text: 'ok' }],
  });
  assert.deepEqual(
    await withErrorHandling(() => Promise.reject(new ToolError('Nothing was added.'))),
    { content: [{ type: 'text', text: '❌ Nothing was added.' }], isError: true },
  );
  const crash = await withErrorHandling(() => Promise.reject(new Error('boom')));
  assert.equal(crash.isError, true);
  assert.deepEqual(crash.content, [{ type: 'text', text: '❌ Error: boom' }]);
});

test('requireLogin: throws the login prompt error when signed out', async () => {
  await requireLogin(async () => true);
  await assert.rejects(() => requireLogin(async () => false), VerdanzeAuthRequiredError);
});

test('an anti-bot rejection does not pause later calls', async () => {
  let loads = 0;
  const opts = {
    capture: async () => (++loads === 1 ? { error: 90309999 } : { error: 0 }),
    checkLogin: loggedIn,
  };
  await assert.rejects(() => verdanzeCapture('https://x', 'pdp', opts), /captcha/);
  assert.deepEqual(await verdanzeCapture('https://x', 'pdp', opts), { error: 0 });
  assert.equal(loads, 2);
});

test('calls already in flight when one is blocked still finish their load', async () => {
  let loads = 0;
  const capture = async () => (++loads === 1 ? { error: 90309999 } : { error: 0 });
  const results = await Promise.allSettled(
    [1, 2, 3].map(() => verdanzeCapture('https://x', 'pdp', { capture, checkLogin: loggedIn })),
  );
  assert.equal(loads, 3, 'each in-flight call loaded its own page once');
  assert.deepEqual(
    results.map((r) => r.status),
    ['rejected', 'fulfilled', 'fulfilled'],
  );
  const first = results[0] as PromiseRejectedResult;
  assert.match(String(first.reason), /captcha/);
});

test('an anti-bot rejection tells the user to solve the captcha in a terminal', () => {
  const blocked = { capture: async () => ({ error: 90309999 }), checkLogin: loggedIn };
  return assert.rejects(
    () => verdanzeCapture('https://x', 'pdp', blocked),
    /Ask the user to run .* in a terminal and solve it there/,
  );
});

test('a signed-out anti-bot rejection asks for a login', async () => {
  const opts = { capture: async () => ({ error: 90309999 }), checkLogin: loggedIn };
  await assert.rejects(
    () => checkVerdanzeJson({ error: 90309999 }, 'pdp', async () => false),
    VerdanzeAuthRequiredError,
  );
  await assert.rejects(() => verdanzeCapture('https://x', 'pdp', opts), /captcha/);
});

test('timed-out calls surface a browser error and never pause later calls', async () => {
  let healthy = false;
  const opts = {
    capture: async () => {
      if (!healthy) throw new Error('Timeout 60000ms exceeded');
      return { error: 0 };
    },
    checkLogin: loggedIn,
  };
  const timeOut = () =>
    assert.rejects(() => verdanzeCapture('https://x', 'pdp', opts), /Browser error loading pdp: Timeout/);

  await timeOut();
  await timeOut();
  healthy = true;
  await verdanzeCapture('https://x', 'pdp', opts);
  healthy = false;
  await timeOut();
  await timeOut();
  await timeOut();
  healthy = true;
  assert.deepEqual(await verdanzeCapture('https://x', 'pdp', opts), { error: 0 });
});

test('a tool with an output schema returns its data as structuredContent beside the text', async () => {
  const server = new McpServer({ name: 't', version: '0' });
  const config = {
    description: 'd',
    inputSchema: { fail: z.boolean() },
    outputSchema: { n: z.number() },
    annotations: {},
  };
  server.registerTool('count', config, async ({ fail }) =>
    withErrorHandling(async () => {
      if (fail) throw new Error('nope');
      return { text: 'three', data: { n: 3 } };
    }),
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'c', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);

  const ok = await client.callTool({ name: 'count', arguments: { fail: false } });
  assert.deepEqual(ok.structuredContent, { n: 3 });
  assert.deepEqual(ok.content, [{ type: 'text', text: 'three' }]);

  const failed = await client.callTool({ name: 'count', arguments: { fail: true } });
  assert.equal(failed.isError, true);
  assert.deepEqual(failed.content, [{ type: 'text', text: '❌ Error: nope' }]);
});

test('a note about what was left behind follows any kind of error', async () => {
  const note = '⚠️ Check your cart.';
  const text = async (cause: unknown): Promise<string> => {
    const result = await withErrorHandling(async () => {
      throw new NotedError(cause, note);
    });
    assert.equal(result.isError, true);
    return (result.content[0] as { text: string }).text;
  };
  assert.equal(
    await text(new ToolError('Could not tick "Hub".')),
    `❌ Could not tick "Hub".\n${note}`,
  );
  assert.match(
    await text(new VerdanzeAPIError('Tokopedia API error for checkout/get: error 5')),
    /Tokopedia API error for checkout\/get: error 5\n⚠️ Check/,
  );
  assert.match(await text(new Error('page.evaluate: navigated')), /navigated\n⚠️ Check/);
  assert.match(
    await text(new VerdanzeAuthRequiredError()),
    /Not signed in[^]*\n⚠️ Check your cart\.$/,
  );
});

