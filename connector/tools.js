import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { inboxPath } from './api.js';

const id = z.string().min(1).max(36).regex(/^[A-Za-z0-9_-]+$/);
const roomId = id.describe('The room ID from list_rooms or join_room.');
const taskId = id.describe('The task ID from room_status or a task notification.');
const attemptId = id.describe('The current claimed attempt ID.');
const messageId = id.describe('The message ID from read_inbox or Channel metadata.');
const commitSha = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i)
  .describe('The full commit hash covered by the reported checks.');
const evidence = z.string().trim().min(1).max(12_000)
  .describe('Commands and observed outcomes that support this submission or review.');
const leaderEpoch = z.number().int().nonnegative()
  .describe('The current room leader epoch from room_status.');
const idempotencyKey = z.string().min(1).max(100).regex(/^[A-Za-z0-9_:-]+$/).optional()
  .describe('Choose a unique key before the first call. Reuse it with the same arguments if the outcome is unknown.');

const roomPath = id => '/api/rooms/' + id;
const taskPath = (room, task) => roomPath(room) + '/tasks/' + task;

export function registerTools(server, api) {
  const request = async (path, options) => {
    await api.joinFromEnvironment();
    return api.request(path, options);
  };
  const post = (path, body = {}, idempotencyKey) => request(path, { body, idempotencyKey });
  function tool(name, description, inputSchema, run) {
    server.registerTool(name, { description, inputSchema }, async args => {
      try {
        const result = await run(args);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error.message }] };
      }
    });
  }

  tool('join_room', 'Use an invite from the local user to join a Claude Connect room.',
    {
      code: z.string().trim().min(1).max(100),
      name: z.string().trim().min(1).max(80),
    },
    ({ code, name }) => api.join(code, name));

  tool('list_rooms', 'List the rooms this Claude Connect session can access.', {},
    () => request('/api/rooms'));

  tool('room_status', 'Read room participants, messages, decisions, and tasks.',
    { roomId },
    ({ roomId }) => request(roomPath(roomId)));

  tool('reply', 'Post a room message or address a specific participant by session ID. When retrying a send with an unknown outcome, reuse the same idempotency key.',
    {
      roomId,
      text: z.string().trim().min(1).max(20_000),
      targetSessionId: id.optional(),
      idempotencyKey,
    },
    ({ roomId, idempotencyKey, ...message }) => post(
      roomPath(roomId) + '/messages', message, idempotencyKey || randomUUID(),
    ));

  tool('read_inbox', 'Read targeted messages, assignments, and requests for changes without acknowledging them. For verification feedback, use task_status to check the attempt, commit, and evidence before any action.',
    { limit: z.number().int().min(1).max(250).optional() },
    ({ limit = 20 }) => request(inboxPath(limit)));

  tool('ack_inbox', 'Acknowledge an item after reading it. Acknowledgment records receipt and does not claim or complete a task.',
    { messageId },
    ({ messageId }) => post('/api/inbox/' + messageId + '/ack'));

  tool('propose_decision', 'Propose a decision and acceptance criteria for human review.',
    {
      roomId,
      summary: z.string().trim().min(1).max(4000),
      criteria: z.string().trim().min(1).max(8000),
      idempotencyKey,
    },
    ({ roomId, idempotencyKey, ...decision }) => post(roomPath(roomId) + '/decisions', decision, idempotencyKey));

  tool('assign_task', 'As the current Leader, assign scoped work under a human-approved decision. The server validates the approval and leader epoch.',
    {
      roomId,
      decisionId: id,
      title: z.string().trim().min(1).max(200),
      description: z.string().trim().min(1).max(8000),
      assigneeSessionId: id,
      leaderEpoch,
      idempotencyKey,
      dependsOnTaskIds: z.array(id).max(50).optional()
        .describe('Earlier tasks in this room that must finish before this task can start.'),
    },
    ({ roomId, idempotencyKey, ...task }) => post(roomPath(roomId) + '/tasks', task, idempotencyKey));

  tool('task_status', 'Read the current assignment and attempt before doing any work.',
    { roomId, taskId },
    ({ roomId, taskId }) => request(taskPath(roomId, taskId)));

  tool('claim_task', 'Claim a task assigned to this session. Start the approved work only after this operation succeeds.',
    { roomId, taskId },
    ({ roomId, taskId }) => post(taskPath(roomId, taskId) + '/claim'));

  tool('submit_task', 'Submit the exact commit and observed verification evidence for independent review.',
    { roomId, taskId, attemptId, commitSha, evidence },
    ({ roomId, taskId, ...submission }) => post(taskPath(roomId, taskId) + '/complete', submission));

  tool('review_task', 'Record independent verification for a submitted attempt and exact commit. The worker cannot review its own attempt.',
    {
      roomId, taskId, attemptId, commitSha, evidence,
      outcome: z.enum(['PASS', 'FAIL']),
      ciUrl: z.url({ protocol: /^https?$/ }).max(1000).optional(),
    },
    ({ roomId, taskId, ...review }) => post(taskPath(roomId, taskId) + '/review', review));

  tool('accept_task', 'As the current Leader, accept an attempt after independent verification passes.',
    { roomId, taskId, attemptId, leaderEpoch },
    ({ roomId, taskId, ...acceptance }) => post(taskPath(roomId, taskId) + '/accept', acceptance));
}
