const idleMs = 2000;
const maximumDelayMs = 30_000;

function channelNotification(message, workOnAssignment) {
  const meta = {
    room_id: message.roomId,
    message_id: message.id,
    kind: message.kind,
  };
  if (message.senderSessionId) meta.sender_session_id = message.senderSessionId;
  if (message.kind === 'task.assigned') {
    meta.task_id = message.taskId;
    meta.decision_id = message.decisionId;
    return {
      content: workOnAssignment
        ? 'A task was assigned to this session. Read it and the approved decision, then use claim_task. Work only if the claim succeeds and follow your local tool permissions. Report the exact commit and checks with submit_task. Leave review to a different session.'
        : 'A task was assigned to this session. Read it and show it to the local user before claiming or starting work.',
      meta,
    };
  }
  return {
    content: 'Room message from ' + message.senderName + ':\n' + message.text,
    meta,
  };
}

export function startSync({ api, server, channels, workOnAssignment, signal }) {
  let awaitingAck;
  const minimumDelay = channels ? idleMs : 15_000;
  let delay = minimumDelay;
  let timer;
  let reportedError;

  const acknowledge = id => api.request('/api/inbox/' + encodeURIComponent(id) + '/ack', {
    body: {},
  });
  async function sync() {
    try {
      if (!await api.joinFromEnvironment()) return;
      if (!channels) {
        await api.request('/api/sessions/heartbeat', { body: {} });
        delay = minimumDelay;
        reportedError = undefined;
        return;
      }
      if (awaitingAck) {
        await acknowledge(awaitingAck);
        awaitingAck = undefined;
      }
      const { messages } = await api.request('/api/inbox?after=0&limit=20');
      for (const message of messages) {
        if (signal.aborted) return;
        // Ignore other event types until the connector knows how to handle them.
        if (message.kind !== 'chat.message' && message.kind !== 'task.assigned') continue;
        await server.notification({
          method: 'notifications/claude/channel',
          params: channelNotification(message, workOnAssignment),
        });
        awaitingAck = message.id;
        await acknowledge(awaitingAck);
        awaitingAck = undefined;
      }
      delay = minimumDelay;
      reportedError = undefined;
    } catch (error) {
      delay = Math.min(delay * 2, maximumDelayMs);
      if (!signal.aborted && reportedError !== error.message) {
        console.error('Claude Connect sync: ' + error.message);
        reportedError = error.message;
      }
    } finally {
      if (!signal.aborted) timer = setTimeout(sync, delay);
    }
  }
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  void sync();
}
