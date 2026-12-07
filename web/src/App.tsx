import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Activity, ArrowUpRight, Check, ChevronDown, ClipboardCheck, Clock3, Copy, DoorOpen, FolderGit2, KeyRound, LayoutGrid, ListTodo, LogOut, MessageSquare, Plus, Radio, Users, X } from 'lucide-react'
import { isOwner, online, request, roomPath, timeLabel, type EventPage, type Identity, type Invite, type Joined, type Project, type Room, type RoomSnapshot, type Session, type StudioEvent } from './api'
import { Office } from './Office'
import type { AreaId } from './officeArt'
import { ChatView, Empty, MonitorView, OfficeSidebar, type Mutate } from './StudioPanels'
import { TasksView } from './TaskView'

const tabs = [
  { name: 'Office', icon: LayoutGrid },
  { name: 'Chat', icon: MessageSquare },
  { name: 'Tasks', icon: ListTodo },
  { name: 'Monitor', icon: Activity },
] as const
type Tab = typeof tabs[number]['name']

const TOKEN_KEY = 'claude-connect-token'
const ROOM_KEY = 'claude-connect-room'

function readableError(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong.'
}

function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal()
  }, [])
  return <dialog ref={ref} className="modal" aria-labelledby="dialog-title" onCancel={event => { event.preventDefault(); close() }}>
    <header className="row-between">
      <h2 id="dialog-title">{title}</h2>
      <button type="button" className="icon-button" onClick={close} aria-label="Close dialog"><X size={19} /></button>
    </header>
    {children}
  </dialog>
}

function RoomForm({ token, projects, onCreate, close }: { token: string; projects: Project[]; onCreate: (project: Project, room: Room) => void; close: () => void }) {
  const [projectId, setProjectId] = useState(projects[0]?.id || '')
  const [createdProject, setCreatedProject] = useState<Project | null>(null)
  const choices = createdProject ? [...projects, createdProject] : projects
  const [projectName, setProjectName] = useState('')
  const [repository, setRepository] = useState('')
  const [roomName, setRoomName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function create(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const project = choices.find(row => row.id === projectId)
        ?? await request<Project>(token, '/projects', { name: projectName.trim(), repository: repository.trim() })
      if (!choices.some(choice => choice.id === project.id)) setCreatedProject(project)
      setProjectId(project.id)
      onCreate(project, await request<Room>(token, '/rooms', { projectId: project.id, name: roomName.trim() }))
    } catch (error) {
      setError(readableError(error))
    } finally {
      setBusy(false)
    }
  }

  return <Modal title="Create a room" close={close}>
    <form className="stack" onSubmit={event => void create(event)}>
      <label>Room name<input value={roomName} onChange={event => setRoomName(event.target.value)} maxLength={120} required placeholder="e.g. Design and development" /></label>
      {choices.length > 0 && <label>Project
        <select value={projectId} onChange={event => setProjectId(event.target.value)}>
          {choices.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          <option value="">New project</option>
        </select>
      </label>}
      {!projectId && <>
        <label>Project name<input value={projectName} onChange={event => setProjectName(event.target.value)} maxLength={120} required placeholder="e.g. Claude Connect" /></label>
        <label>Repository<input value={repository} onChange={event => setRepository(event.target.value)} placeholder="https://github.com/owner/repository" required /></label>
      </>}
      {error && <p className="notice error" role="alert">{error}</p>}
      <button className="button primary" disabled={busy || !roomName.trim()}><Plus size={17} /> {busy ? 'Creating…' : 'Create room'}</button>
    </form>
  </Modal>
}

function ConnectionForm({ onConnect, busy, error }: { onConnect: (token: string, roomId?: string) => Promise<void>; busy: boolean; error: string }) {
  const [value, setValue] = useState('')
  const [name, setName] = useState('')
  const [join, setJoin] = useState(false)
  const [joining, setJoining] = useState(false)
  const [joinError, setJoinError] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!value.trim()) return
    if (!join) {
      await onConnect(value.trim())
      return
    }
    setJoining(true)
    setJoinError('')
    try {
      const admission = await request<Joined>('', '/sessions/join', { code: value.trim(), name: name.trim() })
      await onConnect(admission.token, admission.roomId)
    } catch (error) {
      setJoinError(readableError(error))
    } finally {
      setJoining(false)
    }
  }

  return <section className="panel connect-panel">
    <header className="panel-head"><KeyRound size={17} /><h3>{join ? 'Join a room' : 'Connect to studio'}</h3></header>
    <form className="panel-content stack" onSubmit={event => void submit(event)}>
      {join && <label>Display name<input value={name} onChange={event => setName(event.target.value)} maxLength={80} required /></label>}
      <label>{join ? 'Invite code' : 'Access token'}
        <input type="password" value={value} onChange={event => setValue(event.target.value)}
          placeholder={join ? 'Enter your invite code' : 'Enter your studio token'} autoComplete="off" required />
      </label>
      {(joinError || error) && <p className="notice error" role="alert">{joinError || error}</p>}
      <button className="button primary" disabled={busy || joining || !value.trim() || (join && !name.trim())}>
        <KeyRound size={16} />{busy || joining ? 'Connecting…' : join ? 'Join room' : 'Connect'}
      </button>
      <button className="text-button" type="button" onClick={() => {
        setJoin(!join)
        setValue('')
        setJoinError('')
      }}>{join ? 'Use an access token' : 'Use a room invite'}</button>
    </form>
  </section>
}

function StudioMetrics({ snapshot }: { snapshot: RoomSnapshot | null }) {
  const metrics = [
    { label: 'Online sessions', value: snapshot?.sessions.filter(online).length ?? 0, icon: Users, color: 'jade' },
    { label: 'In progress', value: snapshot?.tasks.filter(task => task.status === 'IN_PROGRESS').length ?? 0, icon: Activity, color: 'blue' },
    { label: 'Pending decisions', value: snapshot?.decisions.filter(decision => decision.status === 'PROPOSED').length ?? 0, icon: Clock3, color: 'gold' },
    { label: 'In verification', value: snapshot?.tasks.filter(task => task.status === 'SUBMITTED').length ?? 0, icon: ClipboardCheck, color: 'violet' },
  ]
  return <div className="metrics">
    {metrics.map(({ label, value, icon: Icon, color }) => <div className="metric" key={label}>
      <span className={'metric-icon ' + color}><Icon size={18} /></span>
      <span className="metric-inner"><strong>{value}</strong><span>{label}</span></span>
    </div>)}
  </div>
}

function RoomStudio({ token, identity, room, project, onCreate, connectionForm }: {
  token: string
  identity: Identity | null
  room: Room | null
  project: Project | undefined
  onCreate: () => void
  connectionForm?: ReactNode
}) {
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null)
  const [events, setEvents] = useState<StudioEvent[]>([])
  const [status, setStatus] = useState<'connecting' | 'live' | 'retrying'>('connecting')
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<Tab>('Office')
  const [area, setArea] = useState<AreaId | null>(null)
  const [selected, setSelected] = useState('')
  const [target, setTarget] = useState('')
  const [invite, setInvite] = useState<Invite | null>(null)
  const [copied, setCopied] = useState(false)
  const freshness = useRef(0)
  const pendingCreates = useRef(new Map<string, { body: string; key: string }>())
  const roomId = room?.id
  const owner = isOwner(identity)
  const activeRoom = snapshot?.room ?? room

  useEffect(() => {
    if (!token || !roomId) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let cursor = 0
    let ticks = 0

    async function synchronize() {
      if (controller.signal.aborted || !roomId) return
      try {
        const page = await request<EventPage>(token, roomPath(roomId, '/events?after=' + cursor + '&limit=100'), undefined, controller.signal)
        if (controller.signal.aborted) return

        if (!ticks || page.events.length || ticks % 5 === 0) {
          const version = ++freshness.current
          const current = await request<RoomSnapshot>(token, roomPath(roomId), undefined, controller.signal)
          if (controller.signal.aborted) return
          if (version === freshness.current) setSnapshot(current)
        }

        cursor = page.nextCursor
        if (page.events.length) setEvents(existing => [...existing, ...page.events].slice(-300))
        ticks += 1
        setStatus('live')
        setError('')
        timer = setTimeout(synchronize, page.events.length === 100 ? 25 : 1800)
      } catch (error) {
        if (controller.signal.aborted) return
        setStatus('retrying')
        setError(readableError(error))
        timer = setTimeout(synchronize, 3000)
      }
    }

    void synchronize()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [roomId, token])

  const mutate: Mutate = async (suffix, body = {}) => {
    if (!roomId) return false
    setActionError('')
    setBusy(true)
    try {
      let key: string | undefined
      if (suffix === '/tasks' || suffix === '/decisions') {
        const serialized = JSON.stringify(body)
        const previous = pendingCreates.current.get(suffix)
        key = previous?.body === serialized ? previous.key : crypto.getRandomValues(new Uint32Array(4)).join('-')
        pendingCreates.current.set(suffix, { body: serialized, key })
      }
      await request(token, roomPath(roomId, suffix), body, undefined, key)
      if (key && pendingCreates.current.get(suffix)?.key === key) pendingCreates.current.delete(suffix)
      const version = ++freshness.current
      try {
        const current = await request<RoomSnapshot>(token, roomPath(roomId))
        if (version === freshness.current) setSnapshot(current)
      } catch (error) {
        setError(readableError(error))
      }
      return true
    } catch (error) {
      setActionError(readableError(error))
      return false
    } finally {
      setBusy(false)
    }
  }

  async function createInvite(kind: Invite['kind'] = 'agent') {
    if (!roomId) return
    setBusy(true)
    setCopied(false)
    setActionError('')
    try {
      setInvite(await request<Invite>(token, roomPath(roomId, '/invites'), { kind }))
    } catch (error) {
      setActionError(readableError(error))
    } finally {
      setBusy(false)
    }
  }

  function inspectSession(session: Session) {
    setSelected(session.id)
    setTarget(session.id)
    setArea(null)
  }

  const lastMessage = snapshot?.messages.at(-1)
  const connection = room ? status : identity ? 'ready' : 'disconnected'
  return <main className="main">
    <div className="room-banner">
      <div>
        <div className="breadcrumb"><FolderGit2 size={14} />{project?.name ?? 'Workspace'}<span>/</span>{room?.name ?? 'Studio'}</div>
        <h1>{room?.name ?? 'Pixel Studio'}</h1>
        {project && <p className="repository">{project.repository}</p>}
      </div>
      <div className="studio-actions">
        <span className={'connection ' + (connection === 'live' || connection === 'ready' ? 'current' : '')}><Radio size={14} />{connection}</span>
        {activeRoom?.paused && <span className="pill proposed">Room paused</span>}
        {owner && room && <button className="button primary" disabled={busy} onClick={() => void createInvite()}><Plus size={16} /> Invite session</button>}
        {owner && !room && <button className="button primary" onClick={onCreate}><Plus size={16} /> New room</button>}
      </div>
    </div>
    <nav className="tabs" aria-label="Studio views">
      {tabs.map(({ name, icon: Icon }) => <button
        type="button" key={name} onClick={() => setTab(name)} aria-current={tab === name ? 'page' : undefined}
        className={tab === name ? 'active' : ''}>
        <Icon size={17} /> {name}
      </button>)}
    </nav>
    {(actionError || error) && <p className="notice error" role="alert">{actionError || error}</p>}
    {tab === 'Office' && <>
      <StudioMetrics snapshot={snapshot} />
      <div className="office-grid">
        <section className="panel office-panel">
          <header className="panel-head office-heading">
            <LayoutGrid size={17} /><h3>Office floor</h3>
            <span className="floor-indicator"><span />{snapshot ? 'ROOM VIEW' : 'FLOOR PLAN'}</span>
          </header>
          <Office snapshot={snapshot} area={area} onArea={value => { setArea(value); setSelected('') }} onSession={inspectSession} />
          <div className="office-footer"><span><span className="member-light online" /> Online session</span><span>Click an area to explore</span></div>
        </section>
        {connectionForm ? <aside>{connectionForm}</aside> :
          <OfficeSidebar snapshot={snapshot} area={area} selectedSession={snapshot?.sessions.find(session => session.id === selected) ?? null}
            owner={owner} mutate={mutate} busy={busy} onTab={setTab} onInvite={kind => void createInvite(kind)} onSession={inspectSession} />}
      </div>
      <section className="panel newest-message">
        <header className="panel-head"><MessageSquare size={17} /><h3>Recent message</h3><button className="text-button push-right" onClick={() => setTab('Chat')}>Open chat <ArrowUpRight size={14} /></button></header>
        <div className="panel-content">
          {lastMessage
            ? <div className="latest"><strong>{lastMessage.senderName}</strong><p>{lastMessage.text}</p><time>{timeLabel(lastMessage.createdAt)}</time></div>
            : <p className="muted compact-copy">No messages yet.</p>}
        </div>
      </section>
    </>}
    {tab !== 'Office' && (!snapshot || !identity
      ? <section className="panel panel-content"><Empty><DoorOpen size={21} />{room ? 'Loading the room…' : 'Connect and create a room to start collaborating.'}</Empty></section>
      : tab === 'Chat'
        ? <ChatView snapshot={snapshot} identity={identity} mutate={mutate} busy={busy} target={target} setTarget={setTarget} />
        : tab === 'Tasks'
          ? <TasksView snapshot={snapshot} identity={identity} token={token} mutate={mutate} busy={busy} />
          : <MonitorView snapshot={snapshot} events={events} token={token} />)}
    {invite && <Modal title="Session invite" close={() => setInvite(null)}>
      <div className="stack">
        <p className="muted compact-copy">{invite.kind === 'human' ? 'Use this one-time code under Use a room invite on the dashboard.' : 'Use this one-time code to join from Claude Desktop.'}</p>
        <div className="invite-code">
          <code>{invite.code}</code>
          <button type="button" className="icon-button" onClick={async () => {
            try {
              await navigator.clipboard.writeText(invite.code)
              setCopied(true)
            } catch {
              setCopied(false)
            }
          }} aria-label={copied ? 'Copied' : 'Copy code'}>{copied ? <Check size={17} /> : <Copy size={17} />}</button>
        </div>
        <span className="muted">Expires {timeLabel(invite.expiresAt)}</span>
      </div>
    </Modal>}
  </main>
}

export function App() {
  const [token, setToken] = useState('')
  const [identity, setIdentity] = useState<Identity | null>(null)
  const [projects, setProjects] = useState<Project[]>([])
  const [rooms, setRooms] = useState<Room[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [newRoom, setNewRoom] = useState(false)
  const [connectionError, setConnectionError] = useState('')
  const [busy, setBusy] = useState(false)
  const connecting = useRef(false)

  async function connect(value: string, roomId?: string) {
    if (connecting.current) return
    connecting.current = true
    setBusy(true)
    setConnectionError('')
    try {
      const me = await request<Identity>(value, '/me')
      const [roomList, projectList] = await Promise.all([
        request<Room[]>(value, '/rooms'),
        request<Project[]>(value, '/projects'),
      ])
      const previous = roomId || sessionStorage.getItem(ROOM_KEY)
      setSelectedId(roomList.find(room => room.id === previous)?.id ?? roomList[0]?.id ?? '')
      setRooms(roomList)
      setProjects(projectList)
      setIdentity(me)
      setToken(value)
      sessionStorage.setItem(TOKEN_KEY, value)
    } catch (error) {
      sessionStorage.removeItem(TOKEN_KEY)
      setConnectionError(readableError(error))
    } finally {
      connecting.current = false
      setBusy(false)
    }
  }

  useEffect(() => {
    const stored = sessionStorage.getItem(TOKEN_KEY)
    if (stored) void connect(stored)
  }, [])

  useEffect(() => {
    if (!token || !identity?.session) return
    const controller = new AbortController()
    function heartbeat() {
      void request(token, '/sessions/heartbeat', {}, controller.signal).catch(() => {})
    }
    heartbeat()
    const timer = setInterval(heartbeat, 30_000)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [token, identity?.session])

  function selectRoom(id: string) {
    setSelectedId(id)
    sessionStorage.setItem(ROOM_KEY, id)
  }

  function disconnect() {
    sessionStorage.removeItem(TOKEN_KEY)
    sessionStorage.removeItem(ROOM_KEY)
    setIdentity(null)
    setToken('')
    setRooms([])
    setProjects([])
    setSelectedId('')
  }

  const room = rooms.find(row => row.id === selectedId) ?? null

  return <>
    <header className="topbar">
      <a className="studio-logo" href="/" aria-label="Claude Connect Studio">
        <span className="logo-icon" aria-hidden="true"><i /><i /><i /><i /><i /></span>
        <span>Claude Connect<span className="studio-subtitle">STUDIO</span></span>
      </a>
      <div className="topbar-right">
        {identity && <div className="room-picker">
          <DoorOpen size={16} />
          <select aria-label="Select room" value={selectedId} onChange={event => {
            if (event.target.value === 'create') setNewRoom(true)
            else selectRoom(event.target.value)
          }}>
            {rooms.length === 0 && <option value="">No rooms</option>}
            {rooms.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
            {isOwner(identity) && <option value="create">+ Create room</option>}
          </select>
          <ChevronDown size={14} />
        </div>}
        {identity && <button className="button flat" onClick={disconnect} title="Disconnect from the studio"><LogOut size={16} /> <span>{identity.session?.name || 'Human'}</span></button>}
      </div>
    </header>
    <RoomStudio key={room?.id || 'empty'}
      token={token} identity={identity} room={room} project={projects.find(project => project.id === room?.projectId)}
      onCreate={() => setNewRoom(true)}
      connectionForm={!identity ? <ConnectionForm onConnect={connect} busy={busy} error={connectionError} /> : undefined} />
    {newRoom && <RoomForm token={token} projects={projects} close={() => setNewRoom(false)} onCreate={(project, created) => {
      setProjects(current => current.some(row => row.id === project.id) ? current : [...current, project])
      setRooms(current => [...current, created])
      selectRoom(created.id)
      setNewRoom(false)
    }} />}
  </>
}
