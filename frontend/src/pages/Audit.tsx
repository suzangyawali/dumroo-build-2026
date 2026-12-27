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
  const requestedTask = params.get('task') ?? ''
  const focusedEvent = params.get('event') ?? ''
  const [selectedTask, setSelectedTask] = useState(requestedTask || 'ALL')
  const active = isActive(task)
  const taskIds = useMemo(
    () => [...new Set([...(task.id !== 'TASK-000' ? [task.id] : []), ...events.map(event => event.taskId)])],
    [events, task.id],
  )
  const actors = useMemo(() => [...new Set(events.map(event => event.actor))].sort(), [events])
  const types = useMemo(() => [...new Set(events.map(event => event.type))].sort(), [events])
  useEffect(() => {
    if (focusedEvent) {
      const eventTask = events.find(event => event.id === focusedEvent)?.taskId
      if (eventTask) setSelectedTask(eventTask)
      return
    }
    if (requestedTask) setSelectedTask(requestedTask)
  }, [events, focusedEvent, requestedTask])
  const filtered = events.filter(event =>
    (!focusedEvent || event.id === focusedEvent)
    && (selectedTask === 'ALL' || event.taskId === selectedTask)
    && (!actor || event.actor === actor)
    && (!eventType || event.type === eventType)
    && (!status || event.status === status)
    && (!text || `${event.label} ${event.type} ${event.reason ?? ''} ${event.details ?? ''} ${event.id} ${event.actor} ${event.taskId}`.toLowerCase().includes(text.toLowerCase()))
  )

  return <Page title="Audit log">
    <div className="grid">
      <Card><h2>Current workflow task</h2>
        <div className="row">Workflow task <Chip tone="line">{task.id}</Chip></div>
        <div className="row">Current state <Chip tone={task.cancellationEnforced || task.status === 'FAILED' ? 'bad' : 'line'}>{statusLabel(task)}</Chip></div>
        <Facts items={[
          ['Issuer', <code>TEACHER-001</code>],
          ['Planner', <code>{task.assignments.planner}</code>],
          ['Writer', <code>{task.assignments.writer || 'Not assigned yet'}</code>],
          ['Solver', <code>{task.assignments.solver || 'Not assigned yet'}</code>],
        ]} />
      </Card>
      <Card><h2>Human controls</h2><p className="muted">Controls apply to {task.id}, not the task selected in the history filter. Pause and cancellation are enforced by the backend.</p>
        <div className="row control-actions">
          <button className="btn primary" onClick={togglePause} disabled={!active || task.status === 'AWAITING_APPROVAL'}>{task.paused ? <><Play size={15} />Resume task</> : <><Pause size={15} />Pause task</>}</button>
          <button className="btn danger" onClick={() => setConfirm(true)} disabled={!active || task.status === 'AWAITING_APPROVAL'}><X size={15} />Cancel task</button>
        </div>
        {task.status === 'AWAITING_APPROVAL' && <div className="tile">The verification receipts are final; cancellation is disabled while the teacher decides whether to release the worksheet.</div>}
        {task.cancellationEnforced
          ? <div className="tile bad-box" role="status"><b>Cancellation enforced by backend.</b><p>Further workflow transitions and broker messages are rejected with TASK_CANCELLED.</p></div>
          : <div className="tile">The backend checks this task state before accepting broker messages, scoring results, or releasing a worksheet.</div>}
      </Card>
    </div>
    <h2>Task-level activity history</h2>
    <p className="muted">Events are persisted by the backend. Workflow events, registry checks, and opt-in security runs share this audit log.</p>
    <Card>
      <div className="grid audit-filters">
        <label className="field">Task<select value={selectedTask} onChange={event => { setSelectedTask(event.target.value); setParams({}) }} aria-label="Task filter">
          <option value="ALL">All tasks & scenarios</option>
          {taskIds.map(id => <option value={id} key={id}>{id}</option>)}
        </select><small>Show all events or filter to one task or security run.</small></label>
        <label className="field">Actor<select value={actor} onChange={event => setActor(event.target.value)}><option value="">All actors</option>{actors.map(value => <option key={value}>{value}</option>)}</select></label>
        <label className="field">Event type<select value={eventType} onChange={event => setEventType(event.target.value)}><option value="">All event types</option>{types.map(value => <option key={value}>{value}</option>)}</select></label>
        <label className="field">Status<select value={status} onChange={event => setStatus(event.target.value)}><option value="">All statuses</option>{[...new Set(events.map(event => event.status))].sort().map(value => <option key={value}>{value}</option>)}</select></label>
        <label className="field">Search<input value={text} onChange={event => setText(event.target.value)} placeholder="Event, reason, or details" /></label>
      </div>
      {focusedEvent && <div className="row between"><p className="muted">Showing the requested audit event {focusedEvent}.</p><button className="link" onClick={() => { setParams({}); setSelectedTask('ALL') }}>Clear event focus</button></div>}
      {filtered.length
        ? <div className="table" tabIndex={0}><table><thead><tr>{['Timestamp', 'Task', 'Actor', 'Event', 'Status', 'Reason', 'Details'].map(label => <th key={label}>{label}</th>)}</tr></thead>
          <tbody>{filtered.map(event => <tr key={event.id} className={event.status === 'REJECTED' ? 'flag' : ''}>
            <td><code>{event.time}</code></td><td><code>{event.taskId}</code></td><td><code>{event.actor}</code></td>
            <td>{event.label} · <code>{event.type}</code></td><td><Chip tone={event.status === 'REJECTED' ? 'bad' : 'soft'}>{event.status}</Chip></td>
            <td>{event.reason ? <Chip tone="bad">{event.reason}</Chip> : '—'}</td><td>{event.details ?? '—'}{event.reputationImpact ? ` (reputation impact: ${event.reputationImpact})` : ''}</td>
          </tr>)}</tbody></table></div>
        : <p className="muted">No audit events match these filters.</p>}
    </Card>
    <Card><h2>Audit integrity and limitations</h2>
      <p className="muted">Audit records are append-only through the application API and include stable task IDs and reason codes. Database administrators can still alter stored records; the hash-chain/administrator-resistant controls are outside this prototype.</p>
      <p>Cancellation is enforced server-side before accepting messages, scoring, or releasing a worksheet.</p>
    </Card>
    {confirm && <Modal title={`Cancel ${task.id}?`} onClose={() => setConfirm(false)}><p>This cancels the task on the backend, rejects later messages and transitions, and records the cancellation. A currently running backend request may finish, but later workflow transitions and reputation processing are guarded by task state.</p>
      <div className="row between"><button className="btn" onClick={() => setConfirm(false)}>Keep task</button><button className="btn danger" onClick={() => { cancel(); setConfirm(false) }}>Cancel task</button></div></Modal>}
  </Page>
}
