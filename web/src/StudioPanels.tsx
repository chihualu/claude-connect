import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, Check, CirclePause, CirclePlay, ClipboardList, Crown, DoorOpen, Download, LibraryBig, MessageSquare, Send, Users } from 'lucide-react'
import { fetchRoomHistory, isOwner, online, timeLabel, type Decision, type Identity, type Invite, type RoomSnapshot, type Session, type StudioEvent } from './api'
import { agentArea } from './Office'
import { areas, type AreaId } from './officeArt'

export type Mutate = (path: string, body?: object) => Promise<boolean>

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty-state">{children}</div>
}

export function Member({ session, leader, onClick }: { session: Session; leader?: boolean; onClick?: () => void }) {
  const connection = online(session)
  const content = <>
    <span className={'member-light' + (connection ? ' online' : '')} />
    <span className="member-name">{session.name}</span>
    {leader ? <Crown className="leader-icon" size={14} /> : null}
    <span className="member-state">{connection ? 'Online' : 'Offline'}</span>
  </>
  return onClick
    ? <button type="button" className="member-row" onClick={onClick}>{content}</button>
    : <div className="member-row">{content}</div>
}

export function DecisionCard({ decision, mayApprove, busy, mutate }: {
  decision: Decision
  mayApprove: boolean
  busy: boolean
  mutate: Mutate
}) {
  const [veto, setVeto] = useState(false)
  const [reason, setReason] = useState('')
  const path = '/decisions/' + decision.id

  return <div className="decision-card">
    <div className="row-between">
      <strong>{decision.summary}</strong>
      <span className={'pill ' + decision.status.toLowerCase()}>{decision.status.toLowerCase()}</span>
    </div>
    <p>{decision.criteria}</p>
    {decision.vetoReason && <p className="muted">Veto reason · {decision.vetoReason}</p>}
    {mayApprove && decision.status !== 'VETOED' && <div className="row-actions">
      {decision.status === 'PROPOSED' && <button disabled={busy} className="button small primary" onClick={() => void mutate(path + '/approve')}><Check size={14} /> Approve</button>}
      <button disabled={busy} className="button small" onClick={() => setVeto(!veto)}>Veto</button>
    </div>}
    {veto && <form className="row-actions" onSubmit={async event => {
      event.preventDefault()
      if (await mutate(path + '/veto', { reason: reason.trim() || undefined })) setVeto(false)
    }}>
      <input aria-label="Veto reason" value={reason} onChange={event => setReason(event.target.value)} placeholder="Reason (optional)" maxLength={2000} />
      <button disabled={busy} className="button small danger">Confirm veto</button>
    </form>}
  </div>
}

export function ChatView({ snapshot, identity, busy, mutate, target, setTarget }: {
  snapshot: RoomSnapshot
  identity: Identity
  busy: boolean
  mutate: Mutate
  target: string
  setTarget: (target: string) => void
}) {
  const [text, setText] = useState('')
  const [summary, setSummary] = useState('')
  const [criteria, setCriteria] = useState('')
  const [propose, setPropose] = useState(false)
  const mayApprove = isOwner(identity)
  const mayPropose = identity.kind === 'human' || !snapshot.room.paused

  return <div className="view-grid">
    <section className="panel">
      <header className="panel-head"><MessageSquare size={17} /><h3>Room chat</h3><span className="panel-count">{snapshot.messages.length}</span></header>
      <div className="messages">
        {snapshot.messages.length === 0 && <Empty>Write the first message to start the discussion.</Empty>}
        {snapshot.messages.map(message => {
          const to = snapshot.sessions.find(session => session.id === message.targetSessionId)?.name
          return <article className="message" key={message.id}>
            <span className={'initial' + (message.senderSessionId ? ' agent' : '')}>{(message.senderName || 'Human').slice(0, 1)}</span>
            <div>
              <div className="message-heading"><strong>{message.senderName || 'Human'}</strong>{to && <span className="message-target">to {to}</span>}<time>{timeLabel(message.createdAt)}</time></div>
              <p>{message.text}</p>
            </div>
          </article>
        })}
      </div>
      <form className="compose" onSubmit={async event => {
        event.preventDefault()
        if (!text.trim()) return
        if (await mutate('/messages', { text: text.trim(), targetSessionId: target || undefined })) setText('')
      }}>
        <label htmlFor="chat-text" className="sr-only">Room message</label>
        <textarea id="chat-text" value={text} placeholder="Write a room message…" onChange={event => setText(event.target.value)} rows={3} maxLength={20_000} required />
        <div className="row-between">
          <label className="compose-target">To
            <select aria-label="Message target" value={target} onChange={event => setTarget(event.target.value)}>
              <option value="">Everyone</option>
              {snapshot.sessions.map(session => <option key={session.id} value={session.id}>{session.name}</option>)}
            </select>
          </label>
          <button className="button primary" disabled={busy || !text.trim()}><Send size={15} /> Send</button>
        </div>
      </form>
    </section>

    <section className="panel">
      <header className="panel-head">
        <ClipboardList size={17} /><h3>Decisions</h3>
        {mayPropose && <button className="button small push-right" onClick={() => setPropose(!propose)}>{propose ? 'Close' : 'New decision'}</button>}
      </header>
      <div className="panel-content stack">
        {propose && <form className="stack inset-form" onSubmit={async event => {
          event.preventDefault()
          if (await mutate('/decisions', { summary: summary.trim(), criteria: criteria.trim() })) {
            setPropose(false)
            setSummary('')
            setCriteria('')
          }
        }}>
          <label>Proposal<input value={summary} onChange={event => setSummary(event.target.value)} maxLength={4000} required /></label>
          <label>Acceptance criteria<textarea value={criteria} onChange={event => setCriteria(event.target.value)} maxLength={10_000} rows={3} required /></label>
          <button className="button primary" disabled={busy || !summary.trim() || !criteria.trim()}>Propose decision</button>
        </form>}
        {snapshot.decisions.length === 0 && !propose && <Empty>Decisions from the discussion appear here.</Empty>}
        {[...snapshot.decisions].reverse().map(decision => <DecisionCard key={decision.id} decision={decision} mayApprove={mayApprove} busy={busy} mutate={mutate} />)}
      </div>
    </section>
  </div>
}

const areaActions: Record<AreaId, { title: string; description: string; destination: 'Chat' | 'Tasks' | 'Monitor' }> = {
  reception: { title: 'Reception', description: 'Join the room from a connected Claude session with an invite code.', destination: 'Monitor' },
  meeting: { title: 'Meeting Room', description: 'Discuss proposals and turn the outcome into an approval-ready decision.', destination: 'Chat' },
  library: { title: 'Library', description: 'Read recorded decisions and their acceptance criteria.', destination: 'Chat' },
  command: { title: 'Command Center', description: 'See who is leading the room and inspect the current assignments.', destination: 'Tasks' },
  development: { title: 'Development', description: 'Open assignments, progress, and submitted changes.', destination: 'Tasks' },
  qa: { title: 'QA Lab', description: 'Inspect independent reviews, CI evidence, and the commit under verification.', destination: 'Tasks' },
  human: { title: 'Human Desk', description: 'Approve or veto decisions, pause work, and finalize accepted tasks.', destination: 'Chat' },
  lounge: { title: 'Lounge', description: 'See connected sessions waiting for work.', destination: 'Monitor' },
}

export function OfficeSidebar({ snapshot, area, selectedSession, owner, busy, mutate, onTab, onInvite, onSession }: {
  snapshot: RoomSnapshot | null
  area: AreaId | null
  selectedSession: Session | null
  owner: boolean
  busy: boolean
  mutate: Mutate
  onTab: (tab: 'Chat' | 'Tasks' | 'Monitor') => void
  onInvite: (kind: Invite['kind']) => void
  onSession: (session: Session) => void
}) {
  const selected = area ? areaActions[area] : null
  const lead = snapshot?.sessions.find(session => session.id === snapshot.room.leaderSessionId)
  const candidates = snapshot?.sessions.filter(session => session.kind === 'agent') ?? []

  return <aside className="office-sidebar">
    <section className="panel">
      <header className="panel-head"><Users size={17} /><h3>Studio floor</h3><span className="panel-count">{snapshot?.sessions.length ?? 0}</span></header>
      <div className="panel-content compact">
        {selectedSession && snapshot ? <div className="area-detail">
          <Member session={selectedSession} leader={selectedSession.id === lead?.id} />
          <p>{areas.find(zone => zone.id === agentArea(selectedSession, snapshot))?.name}</p>
          <button className="text-button" onClick={() => onTab('Chat')}>Message session <ArrowRight size={14} /></button>
        </div> : selected ? <div className="area-detail">
          <h4>{selected.title}</h4><p>{selected.description}</p>
          {area === 'reception' && owner && snapshot
            ? <div className="row-actions"><button className="text-button" onClick={() => onInvite('agent')}>Invite agent <ArrowRight size={14} /></button><button className="text-button" onClick={() => onInvite('human')}>Invite human <ArrowRight size={14} /></button></div>
            : <button className="text-button" onClick={() => onTab(selected.destination)} disabled={!snapshot}>Open {selected.destination} <ArrowRight size={14} /></button>}
        </div> : <div className="area-detail">
          <h4>Session roster</h4>
          <p>{snapshot?.sessions.length ? 'Select a session or a room on the map to inspect it.' : 'Connect a Claude session to bring the studio to life.'}</p>
        </div>}
        {snapshot?.sessions.map(session => <Member session={session} leader={session.id === lead?.id} key={session.id} onClick={() => onSession(session)} />)}
        {!snapshot?.sessions.length && <div className="empty-inline"><DoorOpen size={17} /><span>No sessions connected</span></div>}
      </div>
    </section>

    <section className="panel">
      <header className="panel-head"><Crown size={17} /><h3>Room controls</h3></header>
      <div className="panel-content compact control-block">
        {owner && candidates.length ? <label>Leader
          <select value={lead?.id ?? ''} disabled={busy} onChange={event => {
            void mutate('/leader', { sessionId: event.target.value || null })
          }}>
            <option value="">No leader</option>
            {candidates.map(session => <option key={session.id} value={session.id}>{session.name}</option>)}
          </select>
        </label> : <p className="muted compact-copy">{lead ? 'Leader · ' + lead.name : 'No leader assigned'}</p>}
        {owner && snapshot && <button disabled={busy} className="button full" onClick={() => void mutate('/pause', { paused: !snapshot.room.paused })}>
          {snapshot.room.paused ? <CirclePlay size={16} /> : <CirclePause size={16} />}
          {snapshot.room.paused ? 'Resume room' : 'Pause room'}
        </button>}
      </div>
    </section>
  </aside>
}

export function MonitorView({ snapshot, events, token }: { snapshot: RoomSnapshot; events: StudioEvent[]; token: string }) {
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')
  const exportRequest = useRef<AbortController | null>(null)
  const roomId = snapshot.room.id

  useEffect(() => () => exportRequest.current?.abort(), [])

  async function downloadHistory() {
    if (exportRequest.current) return
    const request = new AbortController()
    exportRequest.current = request
    setExporting(true)
    setExportError('')

    try {
      const history = await fetchRoomHistory(token, roomId, request.signal)
      if (request.signal.aborted) return

      const url = URL.createObjectURL(history)
      const link = document.createElement('a')
      link.href = url
      link.download = 'room-' + roomId + '.json'
      document.body.append(link)
      try {
        link.click()
      } finally {
        link.remove()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
    } catch (error) {
      if (!request.signal.aborted) {
        setExportError(error instanceof Error ? error.message : 'The room history could not be downloaded.')
      }
    } finally {
      exportRequest.current = null
      if (!request.signal.aborted) setExporting(false)
    }
  }

  return <div className="view-grid">
    <section className="panel">
      <header className="panel-head"><Users size={17} /><h3>Sessions</h3><span className="panel-count">{snapshot.sessions.length}</span></header>
      <div className="panel-content stack">
        {!snapshot.sessions.length && <Empty>Waiting for the first session to join.</Empty>}
        {snapshot.sessions.map(session => <div key={session.id}>
          <Member session={session} leader={session.id === snapshot.room.leaderSessionId} />
          <p className="muted last-seen">Last seen {timeLabel(session.lastSeenAt) || '—'}</p>
        </div>)}
      </div>
    </section>

    <section className="panel">
      <header className="panel-head">
        <LibraryBig size={17} /><h3>Activity</h3><span className="panel-count">{events.length}</span>
        <button className="button small" type="button" disabled={exporting} aria-busy={exporting} onClick={() => void downloadHistory()}>
          <Download size={14} aria-hidden="true" />{exporting ? 'Preparing download…' : 'Download history'}
        </button>
      </header>
      <div className="panel-content event-feed">
        {exportError && <p className="notice error" role="alert">Download failed. {exportError}</p>}
        {events.length === 0 && <Empty>Room activity will appear here.</Empty>}
        {[...events].reverse().map((event, index) => <div className="event-row" key={event.id ?? event.sequence ?? index}>
          <span className="member-light online" />
          <span>{event.type.replace(/[_\.]/g, ' ')}</span>
          <time>{timeLabel(event.createdAt)}</time>
        </div>)}
      </div>
    </section>
  </div>
}
