export interface Identity {
  kind: 'human' | 'agent'
  session?: Session
}

export interface Project {
  id: string
  name: string
  repository: string
}

export interface Room {
  id: string
  projectId: string
  name: string
  paused: boolean
  leaderSessionId: string | null
  leaderEpoch: number
}

export interface Session {
  id: string
  name: string
  kind: 'human' | 'agent'
  createdAt: string
  lastSeenAt: string
}

export interface Message {
  id: string
  senderSessionId: string | null
  senderName: string | null
  targetSessionId: string | null
  text: string
  createdAt: string
}

export interface Decision {
  id: string
  summary: string
  criteria: string
  status: 'PROPOSED' | 'APPROVED' | 'VETOED'
  createdAt: string
  approvedAt: string | null
  vetoReason?: string | null
}

export interface Attempt {
  id: string
  sessionId: string
  commitSha: string | null
  evidence: string | null
  claimedAt: string
  completedAt: string | null
  retiredAt: string | null
}

export interface Review {
  reviewerSessionId: string
  outcome: 'PASS' | 'FAIL'
  commitSha: string
  evidence: string
  ciUrl: string | null
  createdAt: string
}

export interface Task {
  id: string
  decisionId: string
  title: string
  description: string
  assigneeSessionId: string
  dependsOnTaskIds?: string[]
  status: 'ASSIGNED' | 'IN_PROGRESS' | 'SUBMITTED' | 'CHANGES_REQUESTED' | 'VERIFIED' | 'ACCEPTED' | 'FINALIZED' | 'CANCELLED'
  createdAt: string
  attempt: Attempt | null
  review: Review | null
  ci: Omit<Review, 'reviewerSessionId'> & { source: 'CI' | 'HUMAN' } | null
}

export interface RoomSnapshot {
  room: Room
  sessions: Session[]
  messages: Message[]
  decisions: Decision[]
  tasks: Task[]
}

export interface StudioEvent {
  id?: string
  sequence?: number
  type: string
  createdAt: string
  actorSessionId?: string | null
  payload?: Record<string, unknown>
}

export interface EventPage {
  events: StudioEvent[]
  nextCursor: number
}

export interface Invite {
  code: string
  expiresAt: string
  kind: 'human' | 'agent'
}

export interface Joined {
  token: string
  roomId: string
}

export function isOwner(identity: Identity | null) {
  return identity?.kind === 'human' && !identity.session
}

export function roomPath(roomId: string, suffix = '') {
  return '/rooms/' + encodeURIComponent(roomId) + suffix
}

async function fetchApi(token: string, path: string, body?: object, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  if (token) headers.set('Authorization', 'Bearer ' + token)
  if (body) headers.set('Content-Type', 'application/json')

  const response = await fetch('/api' + path, {
    ...init,
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
    headers,
  })

  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new Error(typeof data?.error === 'string' ? data.error : 'Request failed (' + response.status + ')')
  }
  return response
}

export async function request<T>(token: string, path: string, body?: object, signal?: AbortSignal, idempotencyKey?: string): Promise<T> {
  const headers = idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined
  const response = await fetchApi(token, path, body, { signal, headers })
  return response.json().catch(() => null) as Promise<T>
}

export async function fetchRoomHistory(token: string, roomId: string, signal: AbortSignal) {
  const response = await fetchApi(token, roomPath(roomId, '/export'), undefined, { signal, cache: 'no-store' })
  if (!response.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) {
    throw new Error('The server did not return a JSON export.')
  }
  return response.blob()
}

export function timeLabel(iso: string) {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export function online(session: Session) {
  return Date.now() - new Date(session.lastSeenAt).getTime() < 120_000
}
