import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Pause, Play, X } from 'lucide-react'
import { useStore, isActive } from '../store'
import { statusLabel } from '../task'
import { Card, Chip, Facts, Modal, Page } from '../ui'

export default function Audit() {
  const { task, events, togglePause, cancel } = useStore()
  const [confirm, setConfirm] = useState(false)
  const [params, setParams] = useSearchParams()
  const [actor, setActor] = useState('')
  const [eventType, setEventType] = useState('')
  const [status, setStatus] = useState('')
  const [text, setText] = useState('')
  const [selectedTask, setSelectedTask] = useState(params.get('task') ?? task.id)
  const active = isActive(task)
  const focusedEvent = params.get('event') ?? ''
  const taskIds = useMemo(() => [...new Set([task.id, ...events.map(event => event.taskId)])], [events, task.id])
  const actors = useMemo(() => [...new Set(events.map(event => event.actor))].sort(), [events])
  const types = useMemo(() => [...new Set(events.map(event => event.type))].sort(), [events])
  const requestedTask = params.get('task')
  useEffect(() => {
    if (focusedEvent) {
      const eventTask = events.find(event => event.id === focusedEvent)?.taskId
      if (eventTask) setSelectedTask(eventTask)
      return
    }
    if (requestedTask && taskIds.includes(requestedTask)) setSelectedTask(requestedTask)
  }, [events, focusedEvent, requestedTask, taskIds])
  const filtered = events.filter(event =>
    (!focusedEvent || event.id === focusedEvent)
    && event.taskId === selectedTask
    && (!actor || event.actor === actor)
    && (!eventType || event.type === eventType)
    && (!status || event.status === status)
    && (!text || `${event.label} ${event.reason ?? ''} ${event.details ?? ''} ${event.id}`.toLowerCase().includes(text.toLowerCase()))
  )

  return <Page title="Audit log">
    <div className="grid">
      <Card><h2>Current workflow task</h2>
        <div className="row">Workflow task <Chip tone="line">{task.id}</Chip></div>
        <div className="row">Current state <Chip tone={task.cancellationEnforced ? 'bad' : 'line'}>{statusLabel(task)}</Chip></div>
        <Facts items={[
          ['Issuer', <code>TEACHER-001</code>],
          ['Planner', <code>{task.assignments.planner}</code>],
          ['Writer', <code>{task.assignments.writer || 'Not assigned yet'}</code>],
          ['Solver', <code>{task.assignments.solver || 'Not assigned yet'}</code>],
        ]} />
      </Card>
      <Card><h2>Human controls</h2><p className="muted">Controls apply to {task.id}, not the task selected in the history filter. They change only this browser simulation; no backend task is running.</p>
        <div className="row control-actions">
          <button className="btn primary" onClick={togglePause} disabled={!active}>{task.paused ? <><Play size={15} />Resume simulation</> : <><Pause size={15} />Pause simulation</>}</button>
          <button className="btn danger" onClick={() => setConfirm(true)} disabled={!active}><X size={15} />Cancel simulation</button>
        </div>
        {task.cancellationEnforced
          ? <div className="tile bad-box" role="status"><b>Cancellation enforced in local state.</b><p>Further workflow transitions are blocked. A synthetic late result was recorded as rejected with TASK_CANCELLED.</p></div>
          : <div className="tile">The design’s real guarantee belongs in the backend broker: reject late messages and outputs after cancellation. This frontend shows that intended state transition only.</div>}
      </Card>
    </div>
    <h2>Task-level activity history</h2>
    <p className="muted">Every row in this UI is a synthetic local record. Security runs and task transitions share this list.</p>
    <Card>
      <div className="grid audit-filters">
        <label className="field">Task<select value={selectedTask} onChange={event => { setSelectedTask(event.target.value); setParams({}) }} aria-label="Task filter">
          {taskIds.map(id => <option value={id} key={id}>{id}</option>)}
        </select><small>Choose the current or any task recorded in this session.</small></label>
        <label className="field">Actor<select value={actor} onChange={event => setActor(event.target.value)}><option value="">All actors</option>{actors.map(value => <option key={value}>{value}</option>)}</select></label>
        <label className="field">Event type<select value={eventType} onChange={event => setEventType(event.target.value)}><option value="">All event types</option>{types.map(value => <option key={value}>{value}</option>)}</select></label>
        <label className="field">Status<select value={status} onChange={event => setStatus(event.target.value)}><option value="">All statuses</option>{[...new Set(events.map(event => event.status))].sort().map(value => <option key={value}>{value}</option>)}</select></label>
        <label className="field">Search<input value={text} onChange={event => setText(event.target.value)} placeholder="Event, reason, or details" /></label>
      </div>
      {focusedEvent && <div className="row between"><p className="muted">Showing the requested audit event {focusedEvent}.</p><button className="link" onClick={() => setParams({})}>Clear event focus</button></div>}
      {filtered.length
        ? <div className="table" tabIndex={0}><table><thead><tr>{['Timestamp', 'Task', 'Actor', 'Event', 'Status', 'Reason', 'Details'].map(label => <th key={label}>{label}</th>)}</tr></thead>
          <tbody>{filtered.map(event => <tr key={event.id} className={event.status === 'REJECTED' ? 'flag' : ''}>
            <td><code>{event.time}</code></td><td><code>{event.taskId}</code></td><td><code>{event.actor}</code></td>
            <td>{event.label} · <code>{event.type}</code></td><td><Chip tone={event.status === 'REJECTED' ? 'bad' : event.status === 'SIMULATED' ? 'info' : 'soft'}>{event.status}</Chip></td>
            <td>{event.reason ? <Chip tone="bad">{event.reason}</Chip> : '—'}</td><td>{event.details ?? '—'}</td>
          </tr>)}</tbody></table></div>
        : <p className="muted">No audit events match these filters for {selectedTask}.</p>}
    </Card>
    <Card><h2>Audit integrity and limitations</h2>
      <p className="muted">A production backend should append events with request/task IDs, stable reason codes and restricted access. These browser records are not cryptographically signed or immutable; they reset with the session and can be altered by the user.</p>
      <p>Cancellation enforcement shown here is a frontend state simulation only. The real system must enforce cancellation at the broker before accepting messages, scoring, publishing, or triggering tools.</p>
    </Card>
    {confirm && <Modal title={`Cancel ${task.id}?`} onClose={() => setConfirm(false)}><p>This stops this local workflow simulation and records a rejected late result. No real agent or remote inference is running.</p>
      <div className="row between"><button className="btn" onClick={() => setConfirm(false)}>Keep simulation</button><button className="btn danger" onClick={() => { cancel(); setConfirm(false) }}>Cancel simulation</button></div></Modal>}
  </Page>
}
