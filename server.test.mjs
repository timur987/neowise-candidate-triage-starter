import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

// Use a dedicated port so the suite never collides with a manually
// running server on the app's default port (3000).
const port = process.env.TEST_PORT || 3123;
const baseUrl = `http://127.0.0.1:${port}`;

const MANUAL_REVIEW = { status: 'manual_review', topic: null, draft: null };

// POST to /api/triage. Pass an object (JSON-encoded) or a raw string body.
async function postTriage(body) {
  const res = await fetch(`${baseUrl}/api/triage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

describe('POST /api/triage', () => {
  let server;

  // Start the server for the whole suite so `node --test server.test.mjs`
  // works with no manual setup.
  before(async () => {
    server = spawn('node', ['server.mjs'], {
      env: { ...process.env, PORT: String(port) },
      stdio: 'ignore',
    });

    // If the child fails to start (e.g. port in use), fail immediately
    // instead of silently testing some other process.
    let exited = false;
    server.once('exit', () => {
      exited = true;
    });

    // Poll until the server accepts connections.
    for (let i = 0; i < 50; i++) {
      if (exited) break;
      try {
        if ((await fetch(baseUrl)).ok) return;
      } catch {
        // not up yet
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Сервер не поднялся на ${baseUrl} за 5 секунд`);
  });

  after(async () => {
    if (!server || server.exitCode !== null) return;
    // Ask the server to stop and wait for it to actually exit, so the
    // test run never leaves an orphaned process behind.
    await new Promise((resolve) => {
      server.once('exit', resolve);
      server.kill();
    });
  });

  // Cases that must yield HTTP 200 + ready with the expected topic.
  const readyCases = [
    { name: 'delivery', topic: 'delivery', body: { text: 'Когда будет доставка заказа?' } },
    { name: 'pricing', topic: 'pricing', body: { text: 'Какая цена на этот товар?' } },
    { name: 'other', topic: 'other', body: { text: 'Здравствуйте, у меня вопрос' } },
  ];

  for (const { name, topic, body } of readyCases) {
    it(`Returns ready with topic "${topic}" for a valid ${name} request`, async () => {
      const { status, data } = await postTriage(body);

      assert.equal(status, 200);
      assert.equal(data.status, 'ready');
      assert.equal(data.topic, topic);
      assert.ok(typeof data.draft === 'string' && data.draft.trim().length > 0);
    });
  }

  it('Returns manual_review when timeout is exeeded', async () => {
    const started = Date.now();
    const { status, data } = await postTriage({ text: 'Где мой заказ? [timeout]' });
    const elapsed = Date.now() - started;

    assert.equal(status, 200);
    assert.deepEqual(data, MANUAL_REVIEW);
    // The mock waits 1200ms on [timeout]; the server must cut it off at ~300ms.
    assert.ok(elapsed < 1000, `Timeout is exceeded (it took ${elapsed}ms)`);
  });

  // Cases that must yield HTTP 200 + manual_review: model error, timeout,
  // bad model output, disallowed topic, or an empty draft.
  const manualReviewCases = [
    { name: 'model error', body: { text: 'Тестовая заявка [error]' } },
    { name: 'bad JSON output', body: { text: 'Тестовая заявка [bad-json]' } },
    { name: 'disallowed topic', body: { text: 'Тестовая заявка [bad-topic]' } },
    { name: 'empty draft', body: { text: 'Тестовая заявка [empty-draft]' } },
  ];

  for (const { name, body } of manualReviewCases) {
    it(`Returns manual_review for ${name}`, async () => {
      const { status, data } = await postTriage(body);

      assert.equal(status, 200);
      assert.deepEqual(data, MANUAL_REVIEW);
    });
  }

  // Cases that must yield HTTP 400 + invalid_input.
  const invalidInputCases = [
    { name: 'empty text value', body: { text: '   ' } },
    { name: 'missing text field', body: {} },
    { name: 'non-string text value', body: { text: 123 } },
    { name: 'broken JSON body', body: 'not json' },
  ];

  for (const { name, body } of invalidInputCases) {
    it(`Returns 400 invalid_input for ${name}`, async () => {
      const { status, data } = await postTriage(body);

      assert.equal(status, 400);
      assert.deepEqual(data, { status: 'invalid_input' });
    });
  }
});
