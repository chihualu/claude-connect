import { link, lstat, readFile, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);

export const inboxPath = limit => '/api/inbox?after=0&limit=' + limit + '&includeTaskFeedback=true';

function apiUrl(raw) {
  const url = new URL(raw ?? 'http://127.0.0.1:3000');
  if (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && loopback.has(url.hostname))) {
    throw new Error('Use HTTPS for a remote Claude Connect server.');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('CLAUDE_CONNECT_URL cannot include credentials, a query, or a fragment.');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

async function readSession(path, url) {
  if (!path) return null;
  const info = await lstat(path).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!info) return null;
  if (!info.isFile() || info.size > 4096 ||
      (process.platform !== 'win32' && (info.mode & 0o077))) {
    throw new Error('The Claude Connect session file must be a private regular file (mode 0600).');
  }
  let session;
  try {
    session = JSON.parse(await readFile(path, 'utf8'));
  } catch {
    throw new Error('Cannot read the Claude Connect session file.');
  }
  if (session?.url !== url.href || typeof session.token !== 'string' || !session.token) {
    throw new Error('The session file does not contain a token for this Claude Connect URL.');
  }
  return session.token;
}

async function writeSession(path, url, token) {
  const temporary = path + '.' + randomUUID();
  await writeFile(temporary, JSON.stringify({ url: url.href, token }) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  try {
    await link(temporary, path);
  } finally {
    await unlink(temporary);
  }
}

export async function createApi(env, signal) {
  const url = apiUrl(env.CLAUDE_CONNECT_URL);
  const sessionFile = env.CLAUDE_CONNECT_SESSION_FILE;
  let token = env.CLAUDE_CONNECT_TOKEN || await readSession(sessionFile, url);
  let queuedJoin = Promise.resolve();

  async function request(path, { body, idempotencyKey, authenticated = true } = {}) {
    if (authenticated && !token) {
      throw new Error('Join a room with join_room or configure a saved session first.');
    }
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    let response;
    try {
      response = await fetch(new URL(path.slice(1), url), {
        method: body === undefined ? 'GET' : 'POST',
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      });
    } catch {
      throw new Error('Could not contact Claude Connect. Check the server URL and connection.');
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      let detail = typeof data?.error === 'string' ? data.error : '';
      for (const secret of [token, body?.code]) {
        if (secret) detail = detail.replaceAll(secret, '[redacted]');
      }
      throw new Error(detail.slice(0, 300) ||
        'Claude Connect returned HTTP ' + response.status + '.');
    }
    if (data === null) throw new Error('Claude Connect returned invalid JSON.');
    return data;
  }

  function join(code, name) {
    const operation = queuedJoin.then(async () => {
      const result = await request('/api/sessions/join', {
        body: { code, name },
        authenticated: false,
      });
      if (!token) {
        if (typeof result.token !== 'string' || !result.token) {
          throw new Error('Claude Connect did not issue a session token.');
        }
        token = result.token;
        if (sessionFile) {
          try {
            await writeSession(sessionFile, url, token);
          } catch {
            return {
              session: result.session,
              roomId: result.roomId,
              notice: 'This session is connected. Its token could not be saved to the configured session file.',
            };
          }
        }
      }
      return { session: result.session, roomId: result.roomId };
    });
    queuedJoin = operation.catch(() => {});
    return operation;
  }

  let automaticJoin;
  async function joinFromEnvironment() {
    if (!token && env.CLAUDE_CONNECT_INVITE) {
      automaticJoin ??= join(env.CLAUDE_CONNECT_INVITE, env.CLAUDE_CONNECT_NAME || 'Claude')
        .then(result => {
          if (result.notice) console.error(result.notice);
        })
        .finally(() => { automaticJoin = undefined; });
      await automaticJoin;
    }
    return Boolean(token);
  }

  return { request, join, joinFromEnvironment };
}
