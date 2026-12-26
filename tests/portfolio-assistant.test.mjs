import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GET, POST, resetRateLimitState } from '../api/portfolio-assistant.mjs';

const ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_EFFORT',
  'ASSISTANT_RATE_LIMIT_MAX',
  'ASSISTANT_RATE_LIMIT_WINDOW_SECONDS',
  'ASSISTANT_COOLDOWN_SECONDS',
  'ASSISTANT_DAILY_CAP',
  'ASSISTANT_MONTHLY_CAP',
  'ASSISTANT_RATE_LIMIT_PREFIX',
  'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN',
  'KV_REST_API_URL',
  'KV_REST_API_TOKEN'
];

const originalFetch = globalThis.fetch;

function clearEnv() {
  for (const key of ENV_KEYS) delete process.env[key];
}

function makePostRequest(body, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.ip === null ? {} : { 'x-real-ip': options.ip || '203.0.113.10' }),
    ...(options.headers || {})
  };
  return new Request('https://dayokage.vercel.app/api/portfolio-assistant', {
    method: 'POST',
    headers,
    body: options.raw !== undefined ? options.raw : JSON.stringify(body)
  });
}

async function postJson(body, options) {
  const response = await POST(makePostRequest(body, options));
  const data = await response.json();
  return { response, data };
}

function anthropicText(text, extra = {}) {
  return new Response(JSON.stringify({
    type: 'message',
    content: [{ type: 'text', text }],
    ...extra
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

function anthropicError(status, type, message) {
  return new Response(JSON.stringify({ type: 'error', error: { type, message } }), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

describe('portfolio assistant API', () => {
  beforeEach(() => {
    clearEnv();
    process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';
    resetRateLimitState();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearEnv();
    resetRateLimitState();
  });

  it('GET reports non-secret configuration and disables paid web search', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const response = await GET();
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.deepEqual(data, {
      configured: false,
      model: 'claude-haiku-5-5',
      effort: 'low',
      maxTokens: 200,
      webSearchEnabled: false,
      rateLimit: {
        perIpMax: 5,
        windowSeconds: 600,
        cooldownSeconds: 8,
        dailyCap: 60,
        monthlyCap: 600,
        store: 'instance-memory'
      }
    });
    assert.equal(JSON.stringify(data).includes('test-anthropic-key'), false);
  });

  it('rejects requests when the Anthropic key is missing without calling the provider', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return anthropicText('should not be called');
    };
    const { response, data } = await postJson({ question: 'What is CropCompass?' });
    assert.equal(response.status, 503);
    assert.match(data.error, /ANTHROPIC_API_KEY/);
    assert.equal(fetchCalls, 0);
  });

  it('rejects malformed input before spending quota or calling Anthropic', async () => {
    process.env.ASSISTANT_RATE_LIMIT_MAX = '1';
    process.env.ASSISTANT_COOLDOWN_SECONDS = '0';
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return anthropicText('CropCompass compares harvest sell windows.');
    };

    const badJson = await postJson(null, { raw: '{"question":' });
    assert.equal(badJson.response.status, 400);

    const empty = await postJson({ question: '   ' });
    assert.equal(empty.response.status, 400);

    const tooLong = await postJson({ question: 'a'.repeat(281) });
    assert.equal(tooLong.response.status, 400);

    const unknownProject = await postJson({ question: 'Hello', projectId: 'not-a-project' });
    assert.equal(unknownProject.response.status, 400);

    const oversized = await postJson({ question: 'Hello' }, { raw: JSON.stringify({ question: 'Hello', padding: 'x'.repeat(5000) }) });
    assert.equal(oversized.response.status, 413);

    assert.equal(fetchCalls, 0);

    const valid = await postJson({ question: 'What is CropCompass?' });
    assert.equal(valid.response.status, 200);
    assert.equal(fetchCalls, 1);

    const limited = await postJson({ question: 'One more?' });
    assert.equal(limited.response.status, 429);
    assert.equal(fetchCalls, 1);
  });

  it('calls Anthropic with Haiku 5.5, low effort, a short output budget, and no tools', async () => {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), init, body: JSON.parse(init.body) });
      return anthropicText('CropCompass is a harvest-timing tool for smallholders.');
    };

    const { response, data } = await postJson({ question: 'What is CropCompass?', projectId: 'cropcompass' });
    assert.equal(response.status, 200);
    assert.equal(data.answer, 'CropCompass is a harvest-timing tool for smallholders.');
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('X-RateLimit-Limit'), '5');
    assert.equal(response.headers.get('X-RateLimit-Remaining'), '4');
    assert.equal(calls.length, 1);

    const [call] = calls;
    assert.equal(call.url, 'https://api.anthropic.com/v1/messages');
    assert.equal(call.init.method, 'POST');
    assert.equal(call.init.headers['x-api-key'], 'test-anthropic-key');
    assert.equal(call.init.headers['anthropic-version'], '2026-10-21');
    assert.equal(call.body.model, 'claude-haiku-5-5');
    assert.equal(call.body.max_tokens, 200);
    assert.deepEqual(call.body.output_config, { effort: 'low' });
    assert.deepEqual(call.body.messages, [{ role: 'user', content: 'What is CropCompass?' }]);
    assert.match(call.body.system, /Selected project dossier:\nCropCompass/);
    assert.match(call.body.system, /Cassava is shown as coming soon/);
    assert.equal('tools' in call.body, false);
    assert.equal('temperature' in call.body, false);
    assert.equal(JSON.stringify(call.body).includes('Polymarket Trading System'), false);
  });

  it('sends the whole portfolio overview when no project is selected', async () => {
    let sentBody;
    globalThis.fetch = async (url, init) => {
      sentBody = JSON.parse(init.body);
      return anthropicText('Dayo builds web products and data systems.');
    };
    const { response } = await postJson({ question: 'What does Dayo build?' });
    assert.equal(response.status, 200);
    assert.match(sentBody.system, /Portfolio overview:/);
    assert.match(sentBody.system, /GradeIQ/);
    assert.match(sentBody.system, /CropCompass/);
    assert.match(sentBody.system, /Bayse BTC Research Bot/);
  });

  it('respects the per-visitor cooldown', async () => {
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return anthropicText('Answer one.');
    };
    const first = await postJson({ question: 'First question?' });
    assert.equal(first.response.status, 200);
    const second = await postJson({ question: 'Second question?' });
    assert.equal(second.response.status, 429);
    assert.match(second.data.error, /wait a few seconds/);
    assert.equal(second.data.rateLimit.scope, 'cooldown');
    assert.ok(Number(second.response.headers.get('Retry-After')) > 0);
    assert.equal(fetchCalls, 1);
  });

  it('enforces the per-visitor window independently per IP', async () => {
    process.env.ASSISTANT_RATE_LIMIT_MAX = '2';
    process.env.ASSISTANT_COOLDOWN_SECONDS = '0';
    process.env.ASSISTANT_DAILY_CAP = '0';
    process.env.ASSISTANT_MONTHLY_CAP = '0';
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return anthropicText('Answer.');
    };

    assert.equal((await postJson({ question: 'Q1' }, { ip: '203.0.113.20' })).response.status, 200);
    assert.equal((await postJson({ question: 'Q2' }, { ip: '203.0.113.20' })).response.status, 200);
    const blocked = await postJson({ question: 'Q3' }, { ip: '203.0.113.20' });
    assert.equal(blocked.response.status, 429);
    assert.equal(blocked.data.rateLimit.scope, 'ip');
    assert.match(blocked.data.error, /up to 2 questions per 10 minutes/);
    assert.equal((await postJson({ question: 'Q4' }, { ip: '203.0.113.21' })).response.status, 200);
    assert.equal(fetchCalls, 3);
  });

  it('enforces the deployment-wide daily cap across visitors', async () => {
    process.env.ASSISTANT_RATE_LIMIT_MAX = '10';
    process.env.ASSISTANT_COOLDOWN_SECONDS = '0';
    process.env.ASSISTANT_DAILY_CAP = '2';
    process.env.ASSISTANT_MONTHLY_CAP = '0';
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return anthropicText('Answer.');
    };

    assert.equal((await postJson({ question: 'Q1' }, { ip: '203.0.113.30' })).response.status, 200);
    assert.equal((await postJson({ question: 'Q2' }, { ip: '203.0.113.31' })).response.status, 200);
    const blocked = await postJson({ question: 'Q3' }, { ip: '203.0.113.32' });
    assert.equal(blocked.response.status, 429);
    assert.equal(blocked.data.rateLimit.scope, 'daily');
    assert.match(blocked.data.error, /daily request limit/);
    assert.ok(Number(blocked.response.headers.get('Retry-After')) > 0);
    assert.equal(fetchCalls, 2);
  });

  it('enforces the deployment-wide monthly cap across visitors', async () => {
    process.env.ASSISTANT_RATE_LIMIT_MAX = '10';
    process.env.ASSISTANT_COOLDOWN_SECONDS = '0';
    process.env.ASSISTANT_DAILY_CAP = '0';
    process.env.ASSISTANT_MONTHLY_CAP = '2';
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return anthropicText('Answer.');
    };

    assert.equal((await postJson({ question: 'Q1' }, { ip: '203.0.113.40' })).response.status, 200);
    assert.equal((await postJson({ question: 'Q2' }, { ip: '203.0.113.41' })).response.status, 200);
    const blocked = await postJson({ question: 'Q3' }, { ip: '203.0.113.42' });
    assert.equal(blocked.response.status, 429);
    assert.equal(blocked.data.rateLimit.scope, 'monthly');
    assert.match(blocked.data.error, /monthly request limit/);
    assert.equal(fetchCalls, 2);
  });

  it('maps provider errors to readable messages without leaking the key', async () => {
    process.env.ASSISTANT_COOLDOWN_SECONDS = '0';
    const originalConsoleError = console.error;
    console.error = () => {};
    try {
      const cases = [
        { status: 401, type: 'authentication_error', message: 'invalid x-api-key test-anthropic-key', match: /ANTHROPIC_API_KEY/ },
        { status: 404, type: 'not_found_error', message: 'model not found', match: /claude-haiku-5-5/ },
        { status: 429, type: 'rate_limit_error', message: 'slow down', match: /busy/ },
        { status: 500, type: 'api_error', message: 'upstream down', match: /temporarily unavailable/ }
      ];
      for (const item of cases) {
        globalThis.fetch = async () => anthropicError(item.status, item.type, item.message);
        const { response, data } = await postJson({ question: 'Question?' });
        assert.equal(response.status, 502);
        assert.match(data.error, item.match);
        assert.equal(data.providerStatus, item.status);
        assert.equal(JSON.stringify(data).includes('test-anthropic-key'), false);
      }
    } finally {
      console.error = originalConsoleError;
    }
  });

  it('uses the shared Upstash store when configured and falls back to memory on store failure', async () => {
    process.env.UPSTASH_REDIS_REST_URL = 'https://redis.example.test';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'redis-secret';
    const calls = [];
    globalThis.fetch = async (url, init) => {
      const target = String(url);
      calls.push({ target, init, body: init.body ? JSON.parse(init.body) : null });
      if (target === 'https://redis.example.test') {
        return Response.json({ result: [1, 599000, 1, 1, 'ok'] });
      }
      return anthropicText('Shared-store answer.');
    };

    const { response, data } = await postJson({ question: 'Is Redis used?', projectId: 'gradeiq' });
    assert.equal(response.status, 200);
    assert.equal(data.answer, 'Shared-store answer.');
    assert.equal(response.headers.get('X-RateLimit-Remaining'), '4');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].target, 'https://redis.example.test');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer redis-secret');
    assert.equal(calls[0].body[0], 'EVAL');
    assert.equal(calls[0].body[2], '4');
    assert.match(calls[0].body[3], /^portfolio-assistant:ip:[0-9a-f]+$/);
    assert.equal(calls[0].body[3].includes('203.0.113.10'), false);
    assert.equal(calls[1].target, 'https://api.anthropic.com/v1/messages');

    // A shared-store failure must not block AI traffic; memory limits take over.
    process.env.ASSISTANT_COOLDOWN_SECONDS = '0';
    resetRateLimitState();
    const originalConsoleError = console.error;
    console.error = () => {};
    try {
      globalThis.fetch = async (url, init) => {
        if (String(url) === 'https://redis.example.test') {
          return new Response('down', { status: 500 });
        }
        const body = JSON.parse(init.body);
        assert.equal(body.messages[0].content, 'Fallback question?');
        return anthropicText('Fallback answer.');
      };
      const fallback = await postJson({ question: 'Fallback question?' });
      assert.equal(fallback.response.status, 200);
      assert.equal(fallback.data.answer, 'Fallback answer.');
    } finally {
      console.error = originalConsoleError;
    }
  });

  it('returns 429 with Retry-After when the shared store reports cooldown', async () => {
    process.env.UPSTASH_REDIS_REST_URL = 'https://redis.example.test';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'redis-secret';
    let anthropicCalls = 0;
    globalThis.fetch = async (url) => {
      if (String(url) === 'https://redis.example.test') {
        return Response.json({ result: [0, 8000, -1, -1, 'cooldown'] });
      }
      anthropicCalls += 1;
      return anthropicText('Should not be called.');
    };
    const { response, data } = await postJson({ question: 'Too soon?' });
    assert.equal(response.status, 429);
    assert.equal(data.rateLimit.scope, 'cooldown');
    assert.equal(response.headers.get('Retry-After'), '8');
    assert.equal(anthropicCalls, 0);
  });
});
