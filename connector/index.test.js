import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';

const endpoint = fileURLToPath(new URL('./index.js', import.meta.url));
const message = {
  id: 'message-id',
  roomId: 'room-id',
  kind: 'task.assigned',
  taskId: 'task-id',
  decisionId: 'decision-id',
};
const feedback = {
  ...message,
  id: 'feedback-id',
  kind: 'task.changes_requested',
  attemptId: 'attempt-id',
  commitSha: 'a'.repeat(40),
  text: 'Example free-form verification evidence',
};

async function eventually(condition) {
  const deadline = Date.now() + 8000;
  while (!condition()) {
    assert(Date.now() < deadline, 'Timed out waiting for MCP delivery');
    await delay(25);
  }
}

async function fixture(t, { failFirstAck = false, inboxItem = message } = {}) {
  const requests = [];
  const clients = [];
  let acknowledgments = 0;
  const server = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const data = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
      requests.push({ path: request.url, headers: request.headers, method: request.method, data });
      let payload;
      if (request.url === '/api/sessions/join') {
        assert.deepEqual(data, { code: 'invite-code', name: 'Worker' });
        payload = { session: { id: 'session-id', name: 'Worker' }, roomId: 'room-id', token: 'session-token' };
      } else {
        assert.equal(request.headers.authorization, 'Bearer session-token');
        if (request.url === '/api/rooms') payload = [{ id: 'room-id' }];
        if (request.url === '/api/sessions/heartbeat') payload = { ok: true };
        if (request.url === '/api/inbox?after=0&limit=20&includeTaskFeedback=true') {
          payload = { messages: acknowledgments > Number(failFirstAck) ? [] : [inboxItem] };
        }
        if (request.url === '/api/inbox/' + inboxItem.id + '/ack') {
          acknowledgments += 1;
          if (acknowledgments === 1 && failFirstAck) {
            response.statusCode = 503;
            payload = { error: 'Simulated transient ACK failure.' };
          } else {
            payload = { ok: true };
          }
        }
        if (request.url === '/api/rooms/room-id/messages') {
          assert(request.headers['idempotency-key']);
          payload = { id: 'reply-id', ...data };
        }
        if (request.url === '/api/rooms/room-id/decisions') payload = { id: 'decision-id' };
        if (request.url === '/api/rooms/room-id/tasks') payload = { id: 'task-id' };
        if (request.url === '/api/rooms/room-id/tasks/task-id/claim') {
          response.statusCode = 409;
          payload = { error: 'This room is paused.' };
        }
      }
      assert(payload, 'Unexpected request to ' + request.url);
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(payload));
    } catch (error) {
      response.statusCode = 500;
      response.end(JSON.stringify({ error: error.message }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const temp = await mkdtemp(join(tmpdir(), 'claude-connect-connector-test-'));
  t.after(async () => {
    await Promise.all(clients.map(client => client.close()));
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  async function start({ args = [], env = {}, notifications = [] } = {}) {
    const client = new Client({ name: 'connector-test', version: '0.1.0' });
    clients.push(client);
    client.setNotificationHandler(z.object({
      method: z.literal('notifications/claude/channel'),
      params: z.object({ content: z.string(), meta: z.record(z.string(), z.string()) }),
    }), ({ params }) => { notifications.push(params); });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [endpoint, ...args],
      env: {
        CLAUDE_CONNECT_URL: url,
        ...env,
      },
      stderr: 'pipe',
    });
    await client.connect(transport);
    return client;
  }
  return { start, requests, temp, ackCount: () => acknowledgments };
}

async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  assert(!result.isError, JSON.stringify(result));
  return JSON.parse(result.content[0].text);
}

test('manual MCP uses the room API, resumes a stored identity, and does not auto-ACK', async t => {
  const { start, requests, temp, ackCount } = await fixture(t);
  const sessionFile = join(temp, 'session.json');
  const client = await start({ env: { CLAUDE_CONNECT_SESSION_FILE: sessionFile } });
  assert.equal(client.getServerCapabilities().experimental, undefined);
  const joined = await call(client, 'join_room', { code: 'invite-code', name: 'Worker' });
  assert.equal(joined.roomId, 'room-id');
  assert(!('token' in joined));
  assert.equal(JSON.parse(await readFile(sessionFile, 'utf8')).token, 'session-token');
  if (process.platform !== 'win32') assert.equal((await stat(sessionFile)).mode & 0o777, 0o600);
  assert.deepEqual((await call(client, 'read_inbox')).messages, [message]);
  assert.equal(ackCount(), 0);
  assert.equal((await call(client, 'reply', {
    roomId: 'room-id', text: 'Manual reply', idempotencyKey: 'reply-1',
  })).id, 'reply-id');
  assert.equal(requests.find(request => request.path.endsWith('/messages')).headers['idempotency-key'], 'reply-1');
  assert.deepEqual(await call(client, 'ack_inbox', { messageId: message.id }), { ok: true });
  await client.close();
  const resumed = await start({ env: { CLAUDE_CONNECT_SESSION_FILE: sessionFile } });
  assert.deepEqual(await call(resumed, 'list_rooms'), [{ id: 'room-id' }]);
  assert.equal(requests.filter(request => request.path === '/api/sessions/join').length, 1);
});

test('Channels sends a typed assignment once while retrying the ACK', async t => {
  const { start, requests, ackCount } = await fixture(t, { failFirstAck: true });
  const notifications = [];
  const client = await start({
    args: ['--channels', '--work-on-assignment'],
    env: { CLAUDE_CONNECT_TOKEN: 'session-token' },
    notifications,
  });
  assert.deepEqual(client.getServerCapabilities().experimental, { 'claude/channel': {} });
  await eventually(() => ackCount() === 2);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].meta.kind, 'task.assigned');
  assert.equal(notifications[0].meta.task_id, 'task-id');
  assert.equal(notifications[0].meta.decision_id, 'decision-id');
  assert.match(notifications[0].content, /Work only if the claim succeeds/);
  // The bridge delivers assignments. Claude still has to call the guarded API.
  assert(!requests.some(request => request.path.endsWith('/claim')));
  const result = await client.callTool({
    name: 'claim_task', arguments: { roomId: 'room-id', taskId: 'task-id' },
  });
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, 'This room is paused.');
});

test('decision and task retries forward the same caller key in the header', async t => {
  const { start, requests } = await fixture(t);
  const client = await start({ env: { CLAUDE_CONNECT_TOKEN: 'session-token' } });
  const cases = [
    ['propose_decision', 'decisions', { summary: 'Add activity log', criteria: 'Lists room activity' }],
    ['assign_task', 'tasks', {
      decisionId: 'decision-id', title: 'Add export', description: 'Export room events',
      assigneeSessionId: 'session-id', leaderEpoch: 1, dependsOnTaskIds: [],
    }],
  ];
  for (const [name, route, args] of cases) {
    const idempotencyKey = 'test:' + name;
    for (let i = 0; i < 2; i++) {
      await call(client, name, { roomId: 'room-id', ...args, idempotencyKey });
    }
    await call(client, name, { roomId: 'room-id', ...args });
    const posted = requests.filter(request => request.path === '/api/rooms/room-id/' + route);
    assert.deepEqual(posted.map(request => request.headers['idempotency-key']), [idempotencyKey, idempotencyKey, undefined]);
    assert.deepEqual(posted.map(request => request.data), [args, args, args]);
  }
});

test('manual MCP reads verification feedback without acknowledging or starting repair work', async t => {
  const { start, requests, ackCount } = await fixture(t, { inboxItem: feedback });
  const client = await start({ env: { CLAUDE_CONNECT_TOKEN: 'session-token' } });
  assert.deepEqual((await call(client, 'read_inbox')).messages, [feedback]);
  assert.equal(ackCount(), 0);
  assert(!requests.some(request => request.path.endsWith('/claim')));
});

test('Channels reports failed verification with attempt and commit, even in automatic assignment mode', async t => {
  const { start, requests, ackCount } = await fixture(t, { inboxItem: feedback });
  const notifications = [];
  await start({
    args: ['--channels', '--work-on-assignment'],
    env: { CLAUDE_CONNECT_TOKEN: 'session-token' },
    notifications,
  });
  await eventually(() => ackCount() === 1 && notifications.length === 1);
  const [{ meta, content }] = notifications;
  assert.deepEqual(meta, {
    room_id: feedback.roomId, message_id: feedback.id, kind: feedback.kind,
    task_id: feedback.taskId, decision_id: feedback.decisionId,
    attempt_id: feedback.attemptId, commit_sha: feedback.commitSha,
  });
  assert.match(content, /task_status/);
  assert.match(content, /claim_task before starting a new attempt/);
  assert(!content.includes(feedback.text));
  assert(!requests.some(request => request.path.endsWith('/claim')));
});
