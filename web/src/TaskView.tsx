import { useState } from 'react'
import { ArrowRight, Check, ClipboardList, ExternalLink, FlaskConical, GitCommitHorizontal, ListTodo, Plus } from 'lucide-react'
import { Empty, type Mutate } from './StudioPanels'
import { isOwner, request, roomPath, timeLabel, type Attempt, type Identity, type RoomSnapshot, type Task } from './api'

function TaskStatus({ status }: { status: Task['status'] }) {
  return <span className={'pill ' + status.toLowerCase()}>{status.toLowerCase().replaceAll('_', ' ')}</span>
}

function CommandForm({ action, task, busy, mutate }: { action: 'complete' | 'review' | 'ci'; task: Task; busy: boolean; mutate: Mutate }) {
  const [commit, setCommit] = useState(task.attempt?.commitSha ?? '')
  const [evidence, setEvidence] = useState('')
  const [outcome, setOutcome] = useState('PASS')
  const [ciUrl, setCiUrl] = useState('')
  const title = { complete: 'Submit changes', review: 'Record independent review', ci: 'Attest CI result' }[action]

  return <form className="inset-form stack" onSubmit={async event => {
    event.preventDefault()
    const result = await mutate('/tasks/' + task.id + '/' + action, {
      attemptId: task.attempt?.id,
      commitSha: commit.trim(),
      evidence: evidence.trim(),
      ...(action !== 'complete' ? { outcome, ciUrl: ciUrl.trim() || undefined } : {}),
    })
    if (result) setEvidence('')
  }}>
    <h4>{title}</h4>
    <label>Commit SHA<input value={commit} onChange={event => setCommit(event.target.value)} placeholder="Full Git commit SHA" required /></label>
    {action !== 'complete' && <label>Outcome
      <select value={outcome} onChange={event => setOutcome(event.target.value)}><option value="PASS">Pass</option><option value="FAIL">Fail</option></select>
    </label>}
    <label>Evidence<textarea value={evidence} onChange={event => setEvidence(event.target.value)} rows={3} placeholder="Check results and supporting evidence" required /></label>
    {action !== 'complete' && <label>CI URL (optional)<input type="url" value={ciUrl} onChange={event => setCiUrl(event.target.value)} placeholder="https://…" /></label>}
    <button className="button primary" disabled={busy || !commit.trim() || !evidence.trim()}>{title}</button>
  </form>
}

function TaskEvidence({ title, evidence, commitSha, outcome, ciUrl }: { title: string; evidence: string | null; commitSha: string | null; outcome?: string; ciUrl?: string | null }) {
  const link = ciUrl && /^https?:\/\//i.test(ciUrl) ? ciUrl : null
  return <div className="evidence-block">
    <div className="row-between"><strong>{title}</strong>{outcome && <span className={'pill ' + outcome.toLowerCase()}>{outcome.toLowerCase()}</span>}</div>
    {commitSha && <code className="commit"><GitCommitHorizontal size={15} />{commitSha}</code>}
    {evidence && <p>{evidence}</p>}
    {link && <a href={link} target="_blank" rel="noreferrer">CI run <ExternalLink size={13} /></a>}
  </div>
}

interface AttemptHistory {
  attempt: Attempt
  review: Task['review']
  ci: Task['ci']
}

function TaskHistory({ token, roomId, taskId }: { token: string; roomId: string; taskId: string }) {
  const [history, setHistory] = useState<AttemptHistory[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  return <div className="stack">
    <button type="button" className="button" disabled={loading} onClick={async () => {
      if (history) {
        setHistory(null)
        return
      }
      setLoading(true)
      setError('')
      try {
        setHistory(await request<AttemptHistory[]>(token, roomPath(roomId, '/tasks/' + taskId + '/attempts')))
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not load attempt history.')
      } finally {
        setLoading(false)
      }
    }}>{loading ? 'Loading…' : history ? 'Hide attempt history' : 'Show attempt history'}</button>
    {error && <p className="notice error" role="alert">{error}</p>}
    {history?.length === 0 && <p className="muted">No attempts recorded.</p>}
    {history?.map(({ attempt, review, ci }) => <details className="evidence-block" key={attempt.id}>
      <summary>{timeLabel(attempt.claimedAt)} · {attempt.retiredAt ? 'Retired' : 'Current'}</summary>
      <TaskEvidence title="Submission" commitSha={attempt.commitSha} evidence={attempt.evidence} />
      {review && <TaskEvidence title="Independent review" {...review} />}
      {ci && <TaskEvidence title={ci.source === 'HUMAN' ? 'CI attested by human' : 'CI result'} {...ci} />}
    </details>)}
  </div>
}

function TaskDetail({ task, snapshot, identity, token, busy, mutate }: { task: Task; snapshot: RoomSnapshot; identity: Identity; token: string; busy: boolean; mutate: Mutate }) {
  const owner = isOwner(identity)
  const leader = identity.session?.id === snapshot.room.leaderSessionId
  const assignee = identity.session?.id === task.assigneeSessionId
  const canReview = !assignee
  const path = '/tasks/' + task.id
  const matchedDecision = snapshot.decisions.find(decision => decision.id === task.decisionId)
  const attemptId = task.attempt?.id
  const leaderEpoch = snapshot.room.leaderEpoch
  const prerequisites = (task.dependsOnTaskIds ?? []).map(id => snapshot.tasks.find(row => row.id === id))
  const dependenciesPending = prerequisites.some(row => row?.status !== 'FINALIZED')

  return <div className="panel-content stack">
    <div className="row-between"><h4 className="task-heading">{task.title}</h4><TaskStatus status={task.status} /></div>
    <p className="detail-description">{task.description}</p>
    <dl className="task-meta">
      <div><dt>Decision</dt><dd>{matchedDecision?.summary ?? '—'}</dd></div>
      <div><dt>Assigned to</dt><dd>{snapshot.sessions.find(session => session.id === task.assigneeSessionId)?.name ?? '—'}</dd></div>
    </dl>
    {prerequisites.length > 0 && <div className="evidence-block">
      <strong>Prerequisites</strong>
      <ul className="prerequisite-list">
        {prerequisites.map((row, index) => <li key={row?.id ?? index}>
          <span>{row?.title ?? 'Unavailable task'}</span>
          {row && <TaskStatus status={row.status} />}
        </li>)}
      </ul>
    </div>}
    {task.attempt?.commitSha && <TaskEvidence title="Submitted changes" commitSha={task.attempt.commitSha} evidence={task.attempt.evidence} />}
    {task.review && <TaskEvidence title="Independent review" {...task.review} />}
    {task.ci && <TaskEvidence title={task.ci.source === 'HUMAN' ? 'CI attested by human' : 'CI result'} {...task.ci} />}
    <div className="row-actions">
      {assignee && ['ASSIGNED', 'CHANGES_REQUESTED'].includes(task.status) && <button disabled={busy || snapshot.room.paused || dependenciesPending} className="button primary" onClick={() => void mutate(path + '/claim')}>
        {dependenciesPending ? 'Waiting for prerequisites' : 'Claim task'}
      </button>}
      {leader && !assignee && task.status === 'VERIFIED' && <button disabled={busy || snapshot.room.paused} className="button primary" onClick={() => void mutate(path + '/accept', { attemptId, leaderEpoch })}><Check size={15} /> Accept task</button>}
      {owner && task.status === 'ACCEPTED' && <button disabled={busy || snapshot.room.paused} className="button primary" onClick={() => void mutate(path + '/finalize', { attemptId })}><Check size={15} /> Finalize task</button>}
      {(owner || leader) && task.status === 'CHANGES_REQUESTED' && <button disabled={busy || snapshot.room.paused} className="button" onClick={() => void mutate(path + '/requeue', { attemptId, leaderEpoch })}>Requeue task</button>}
    </div>
    {assignee && task.status === 'IN_PROGRESS' && <CommandForm action="complete" task={task} busy={busy || snapshot.room.paused} mutate={mutate} />}
    {canReview && task.status === 'SUBMITTED' && !task.review && <CommandForm action="review" task={task} busy={busy || snapshot.room.paused} mutate={mutate} />}
    {owner && task.status === 'SUBMITTED' && !task.ci && <CommandForm action="ci" task={task} busy={busy || snapshot.room.paused} mutate={mutate} />}
    <TaskHistory token={token} roomId={snapshot.room.id} taskId={task.id} />
  </div>
}

export function TasksView({ snapshot, identity, token, busy, mutate }: { snapshot: RoomSnapshot; identity: Identity; token: string; busy: boolean; mutate: Mutate }) {
  const [selected, setSelected] = useState('')
  const [assign, setAssign] = useState(false)
  const [decisionId, setDecisionId] = useState('')
  const [assigneeSessionId, setAssignee] = useState('')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [dependencies, setDependencies] = useState<string[]>([])
  const current = snapshot.tasks.find(task => task.id === selected) ?? snapshot.tasks.at(-1)
  const leader = identity.kind === 'agent' && identity.session?.id === snapshot.room.leaderSessionId
  const decisions = snapshot.decisions.filter(decision => decision.status === 'APPROVED')
  const candidates = snapshot.sessions.filter(session => session.kind === 'agent' && session.id !== snapshot.room.leaderSessionId)
  const prerequisiteOptions = snapshot.tasks.filter(task => task.status !== 'CANCELLED')

  return <div className="view-grid task-grid">
    <section className="panel">
      <header className="panel-head"><ListTodo size={17} /><h3>Assignments</h3>
        {leader ? <button className="button small push-right" disabled={!decisions.length || !candidates.length || snapshot.room.paused} onClick={() => setAssign(!assign)}><Plus size={14} /> Assign task</button> : <span className="panel-count">{snapshot.tasks.length}</span>}
      </header>
      <div className="panel-content stack">
        {assign && <form className="inset-form stack" onSubmit={async event => {
          event.preventDefault()
          if (await mutate('/tasks', {
            decisionId, assigneeSessionId, title: title.trim(), description: description.trim(),
            leaderEpoch: snapshot.room.leaderEpoch,
            dependsOnTaskIds: dependencies.filter(id => prerequisiteOptions.some(option => option.id === id)),
          })) {
            setAssign(false)
            setTitle('')
            setDescription('')
            setDependencies([])
          }
        }}>
          <label>Approved decision
            <select value={decisionId} required onChange={event => setDecisionId(event.target.value)}>
              <option value="">Select a decision</option>
              {decisions.map(decision => <option key={decision.id} value={decision.id}>{decision.summary}</option>)}
            </select>
          </label>
          <label>Assignee
            <select value={assigneeSessionId} required onChange={event => setAssignee(event.target.value)}>
              <option value="">Select a session</option>
              {candidates.map(session => <option key={session.id} value={session.id}>{session.name}</option>)}
            </select>
          </label>
          <label>Title<input value={title} onChange={event => setTitle(event.target.value)} maxLength={200} required /></label>
          <label>Description<textarea value={description} onChange={event => setDescription(event.target.value)} rows={3} maxLength={8000} required /></label>
          {prerequisiteOptions.length > 0 && <fieldset className="prerequisite-picker">
            <legend>Prerequisites (optional)</legend>
            {prerequisiteOptions.map(task => <label key={task.id}>
              <input type="checkbox" checked={dependencies.includes(task.id)}
                disabled={!dependencies.includes(task.id) && dependencies.length >= 50}
                onChange={({ target }) => setDependencies(ids => target.checked ? [...ids, task.id] : ids.filter(id => id !== task.id))} />
              <span>{task.title}</span>
            </label>)}
          </fieldset>}
          <button className="button primary" disabled={busy || !title.trim() || !description.trim()}>Assign task</button>
        </form>}
        {!snapshot.tasks.length && <Empty>The Leader can assign tasks after a decision is approved.</Empty>}
        {[...snapshot.tasks].reverse().map(task => <button className={'task-item' + (current?.id === task.id ? ' active' : '')} key={task.id} onClick={() => setSelected(task.id)}>
          <div><strong>{task.title}</strong><TaskStatus status={task.status} /></div><ArrowRight size={17} />
        </button>)}
      </div>
    </section>
    <section className="panel">
      <header className="panel-head"><FlaskConical size={17} /><h3>Verification</h3></header>
      {current ? <TaskDetail key={current.id} task={current} snapshot={snapshot} identity={identity} token={token} busy={busy} mutate={mutate} />
        : <div className="panel-content"><Empty><ClipboardList size={23} /> Select an assignment to inspect its evidence.</Empty></div>}
    </section>
  </div>
}
