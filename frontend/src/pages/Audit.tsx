import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ChevronDown, Pause, Play, X } from 'lucide-react'
import { useStore, isActive } from '../store'
import { statusLabel } from '../task'
import { Card, Chip, Facts, Modal, Page, statusTone } from '../ui'

export default function Audit() {
  const { task, taskAssignments, events, togglePause, cancel } = useStore()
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

  return <Page
    title="Audit & human controls"
    mobileTitle="Audit log"
    sub="Inspect every agent action and enforce server-side pause, resume, cancellation, and grant revocation."
  >
    <div className="grid">
      <Card>
        <div className="row between">
          <div><small>Current collaboration task</small><h2><code>{task.id}</code></h2></div>
          <Chip tone={statusTone(statusLabel(task))}>{statusLabel(task)}</Chip>
        </div>
        <Facts className="four" items={[
          ['Requester', <code>{task.issuerId ?? 'TEACHER-001'}</code>],
          ['Planner', <code>{task.assignments.planner}</code>],
          ['Writer', <code>{task.assignments.writer || 'Pending'}</code>],
          ['Solver', <code>{task.assignments.solver || 'Pending'}</code>],
        ]} />
        {taskAssignments.length > 0 && <div className="row">
          <small>Grants:</small>
          {taskAssignments.map(g => <Chip key={g.grantId} tone={statusTone(g.status)}><code>{g.role}:{g.status}</code></Chip>)}
        </div>}
      </Card>

      <Card>
        <div className="row between">
          <div><h2>Human controls</h2><small>Enforced server-side on {task.id}</small></div>
          <div className="row control-actions">
            <button className="btn primary sm" onClick={togglePause} disabled={!active || task.status === 'AWAITING_APPROVAL'}>
              {task.paused ? <><Play size={14} />Resume</> : <><Pause size={14} />Pause</>}
            </button>
            <button className="btn danger sm" onClick={() => setConfirm(true)} disabled={!active || task.status === 'AWAITING_APPROVAL'}>
              <X size={14} />Cancel & revoke grants
            </button>
          </div>
        </div>
        {task.cancellationEnforced
          ? <div className="tile bad-box" role="status"><small className="redtext"><b>Cancellation enforced:</b> task grants are revoked and later messages, receipts, and release are rejected.</small></div>
          : task.status === 'AWAITING_APPROVAL'
            ? <div className="tile"><small>Verification receipts are final; open Verification &amp; receipts to approve or leave unreleased.</small></div>
            : <div className="tile"><small>Pausing blocks stage advances and broker submissions; cancelling revokes all active task grants immediately.</small></div>}
      </Card>
    </div>

    <Card>
      <div className="row between">
        <div><h2>Activity history</h2><small>Showing {filtered.length} of {events.length} persisted events</small></div>
        {(selectedTask !== 'ALL' || actor || eventType || status || text || focusedEvent) && <button className="link" onClick={() => {
          setParams({})
          setSelectedTask('ALL')
          setActor('')
          setEventType('')
          setStatus('')
          setText('')
        }}>Reset filters</button>}
      </div>

      <div className="grid audit-filters" style={{ '--n': 5 } as React.CSSProperties}>
        <label className="field">Task / scenario
          <select value={selectedTask} onChange={event => { setSelectedTask(event.target.value); setParams({}) }} aria-label="Task filter">
            <option value="ALL">All tasks & scenarios</option>
            {taskIds.map(id => <option value={id} key={id}>{id}</option>)}
          </select>
        </label>
        <label className="field">Actor<select value={actor} onChange={event => setActor(event.target.value)}><option value="">All actors</option>{actors.map(value => <option key={value}>{value}</option>)}</select></label>
        <label className="field">Event type<select value={eventType} onChange={event => setEventType(event.target.value)}><option value="">All types</option>{types.map(value => <option key={value}>{value}</option>)}</select></label>
        <label className="field">Status<select value={status} onChange={event => setStatus(event.target.value)}><option value="">All statuses</option>{[...new Set(events.map(event => event.status))].sort().map(value => <option key={value}>{value}</option>)}</select></label>
        <label className="field">Search<input value={text} onChange={event => setText(event.target.value)} placeholder="Filter text or reason…" /></label>
      </div>

      {filtered.length
        ? <div className="table" tabIndex={0}><table>
          <thead><tr><th>Time (UTC)</th><th>Task / Context</th><th>Actor</th><th>Event</th><th>Status</th><th>Reason</th><th>Details</th></tr></thead>
          <tbody>{[...filtered].reverse().map(event => <tr key={event.id} className={event.status === 'REJECTED' ? 'flag' : ''}>
            <td><code className="tabular">{event.time.slice(11, 19)}</code></td>
            <td><code>{event.taskId}</code></td>
            <td><code>{event.actor}</code></td>
            <td className="wrap"><b>{event.label}</b><small><code>{event.type}</code></small></td>
            <td><Chip tone={statusTone(event.status)}>{event.status}</Chip></td>
            <td>{event.reason ? <Chip tone="bad"><code>{event.reason}</code></Chip> : '—'}</td>
            <td className="wrap">{event.details ?? '—'}{event.reputationImpact ? ` (reputation impact: ${event.reputationImpact})` : ''}</td>
          </tr>)}</tbody>
        </table></div>
        : <p className="muted">No audit events match the active filters.</p>}
    </Card>

    <details className="disclosure">
      <summary><span>Audit integrity boundary & future hash-chaining path</span><ChevronDown size={15} /></summary>
      <small>
        This prototype enforces application-level append-only audit records with unique <code>event_id</code> keys and stable reason codes,
        but it is not tamper-proof against a database administrator with direct MongoDB write access.
        A production upgrade can add <code>prev_event_hash</code> links (SHA-256 over canonical prior events) anchored externally.
      </small>
    </details>

    {confirm && <Modal title={`Cancel ${task.id} and revoke grants?`} onClose={() => setConfirm(false)}>
      <p>The backend cancels the task immediately, marks active task grants <code>revoked</code>, and rejects later workflow steps, signed messages, scoring, and release.</p>
      <div className="row between"><button className="btn" onClick={() => setConfirm(false)}>Keep task</button><button className="btn danger" onClick={() => { cancel(); setConfirm(false) }}>Cancel task</button></div>
    </Modal>}
  </Page>
}
