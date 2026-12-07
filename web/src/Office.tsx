import { useEffect, useRef } from 'react'
import { areas, drawAvatar, drawOffice, MAP_H, MAP_W, type AreaId } from './officeArt'
import { online, type RoomSnapshot, type Session } from './api'

interface OfficeProps {
  snapshot: RoomSnapshot | null
  area: AreaId | null
  onArea: (area: AreaId) => void
  onSession: (session: Session) => void
}

export function agentArea(session: Session, snapshot: RoomSnapshot): AreaId {
  if (session.kind === 'human') return 'human'
  if (snapshot.tasks.some(task => task.assigneeSessionId === session.id && task.status === 'SUBMITTED')) return 'qa'
  if (snapshot.tasks.some(task => task.assigneeSessionId === session.id && ['ASSIGNED', 'IN_PROGRESS', 'CHANGES_REQUESTED'].includes(task.status))) return 'development'
  if (snapshot.room.leaderSessionId === session.id) return 'command'
  if (Date.now() - new Date(session.createdAt).getTime() < 25_000) return 'reception'
  return 'lounge'
}

function Actor({ index }: { index: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => { if (ref.current) drawAvatar(ref.current, index) }, [index])
  return <canvas width="16" height="16" ref={ref} aria-hidden="true" />
}

export function Office({ snapshot, area, onArea, onSession }: OfficeProps) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => { if (ref.current) drawOffice(ref.current) }, [])

  const actors = (snapshot?.sessions ?? []).filter(online).map((session, index) => ({
    session, index, area: agentArea(session, snapshot!),
  }))

  return <div className="office-scene">
    <canvas className="office-art" ref={ref} width={MAP_W} height={MAP_H} aria-hidden="true" />
    {areas.map(zone => {
      const occupants = actors.filter(actor => actor.area === zone.id).length
      return <button
        type="button"
        key={zone.id}
        className={'area-hotspot' + (area === zone.id ? ' is-current' : '')}
        aria-pressed={area === zone.id}
        onClick={() => onArea(zone.id)}
        style={{
          left: zone.x / MAP_W * 100 + '%', top: zone.y / MAP_H * 100 + '%',
          width: zone.w / MAP_W * 100 + '%', height: zone.h / MAP_H * 100 + '%',
          '--zone-color': zone.tint,
        } as React.CSSProperties}
      >
        <span className="area-label">{zone.name}{occupants > 0 && <span className="area-count">{occupants}</span>}</span>
      </button>
    })}
    {actors.map(({ session, index, area: actorArea }) => {
      const zone = areas.find(candidate => candidate.id === actorArea)!
      const group = actors.filter(actor => actor.area === actorArea)
      const position = group.findIndex(actor => actor.session.id === session.id)
      if (position > 3) return null
      const x = zone.x + 12 + (zone.w - 22) * (position + 1) / (Math.min(group.length, 4) + 1)
      const y = zone.y + zone.h - 29 + (position % 2) * 4

      return <button
        type="button"
        key={session.id}
        title={session.name}
        aria-label={'Inspect ' + session.name}
        className={'office-actor' + (actorArea === 'development' ? ' working' : '')}
        onClick={() => onSession(session)}
        style={{ left: x / MAP_W * 100 + '%', top: y / MAP_H * 100 + '%' }}
      >
        <Actor index={index} />
        <span>{session.name}</span>
      </button>
    })}
  </div>
}
