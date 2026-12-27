import { Fragment } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, CircleCheck, Cpu, Database, KeyRound, Play, Radio, ShieldCheck } from 'lucide-react'
import { useStore, isActive } from '../store'
import { Card, Chip, Page, statusTone } from '../ui'
import { progress, stages, statusLabel } from '../task'

export default function Overview() {
  const {
    task, events, completed, agents, attackReports, reputationEvents,
    agentMode, auditorKey, auto, workflowError, startDemo, retryStage, approve,
  } = useStore()
  const p = progress(task.status)
  const auditEvents = events.filter(event => event.type === 'AUDIT_PASSED' || event.type === 'AUDIT_FAILED')
  const passed = auditEvents.filter(event => event.type === 'AUDIT_PASSED').length
  const failed = auditEvents.filter(event => event.type === 'AUDIT_FAILED').length
  const activeCount = isActive(task) ? 1 : 0
  const pendingAudit = isActive(task) && !auditEvents.some(event => event.taskId === task.id) ? 1 : 0
  const unstarted = task.id !== 'TASK-000' && task.status === 'CREATED' && !events.some(event => event.taskId === task.id && event.type === 'TASK_STARTED')
  const stoppedWithError = isActive(task) && !task.paused && !auto && task.status !== 'AWAITING_APPROVAL' && !unstarted
  const readyToApprove = task.status === 'AWAITING_APPROVAL' && task.verification === 'PASS'
  const canStart = !isActive(task) || unstarted || stoppedWithError

  const startLabel = task.id === 'TASK-000' || !isActive(task)
    ? `Start ${agentMode} workflow`
    : unstarted
      ? `Start ${task.id}`
      : stoppedWithError
        ? 'Retry stage'
        : task.paused
          ? 'Workflow paused'
          : task.status === 'AWAITING_APPROVAL'
            ? 'Awaiting approval'
            : 'Workflow running'

  const stats = [
    ['Registered agents', agents.length, 'Verified registry profiles'],
    ['Active task', activeCount, task.id === 'TASK-000' ? 'No active workflow' : statusLabel(task)],
    ['Completed releases', completed, 'Teacher-approved worksheets'],
    ['Signed receipts', reputationEvents.length, 'Auditor-verified evidence'],
  ] as const

  const barTone = task.status === 'COMPLETED' ? 'good' : task.status === 'FAILED' || task.status === 'CANCELLED' ? 'bad' : ''

  return <Page
    title="Network overview"
    mobileTitle="Overview"
    sub={<span>Controlled demo · backend <b>{agentMode}</b> runtime · MongoDB persistence</span>}
    actions={<div className="row">
      <Link className="btn" to="/tasks">Manage tasks</Link>
      {readyToApprove
        ? <button className="btn primary" onClick={approve}><ShieldCheck size={15} />Approve release</button>
        : <button className="btn primary" disabled={!canStart} onClick={stoppedWithError ? retryStage : startDemo}><Play size={15} />{startLabel}</button>}
    </div>}
  >
    {workflowError && isActive(task) && <div className="note-banner bad-box" role="alert">
      <div><b>Workflow paused on backend error:</b> {workflowError}</div>
      <button className="btn primary sm" onClick={retryStage}>Retry stage</button>
    </div>}

    <div className="grid four" style={{ '--n': 4 } as React.CSSProperties}>
      {stats.map(([label, value, desc]) => <Card key={label}>
        <small>{label}</small>
        <div className="num">{value}</div>
        <small className="desk">{desc}</small>
      </Card>)}
    </div>

    <div className="split">
      <Card>
        <div className="row between">
          <div>
            <h2>Current collaboration</h2>
            <small>{task.id} · {task.title}{task.count ? ` · ${task.count} questions` : ''}</small>
          </div>
          <Chip tone={statusTone(statusLabel(task))}>{statusLabel(task)}</Chip>
        </div>

        <div>
          <div className="row between" style={{ marginBottom: 6 }}>
            <small>{p.label}</small>
            <small className="tabular"><b>{p.percent}%</b></small>
          </div>
          <div className={`bar ${barTone}`} role="progressbar" aria-valuenow={p.percent} aria-valuemin={0} aria-valuemax={100} aria-label="Workflow progress">
            <i style={{ width: `${p.percent}%` }} />
          </div>
        </div>

        <div className="stages desk">{stages(task).map((s, i) => <Fragment key={s.role}>
          {i > 0 && <ArrowRight size={16} className="muted" />}
          <div className={`tile ${s.live ? 'live' : ''}`}>
            <div className="row between"><h3>{s.role}</h3><Chip tone={statusTone(s.state)}>{s.state}</Chip></div>
            <div>{s.name}</div>
            <code>{s.id}</code>
            <small>{s.skill}</small>
          </div>
        </Fragment>)}</div>

        <ul className="mob stack">
          {stages(task).map(s => <li key={s.role} className="row between">
            <div><b>{s.role}</b><small><code>{s.id}</code></small></div>
            <Chip tone={statusTone(s.state)}>{s.state}</Chip>
          </li>)}
        </ul>

        <hr />
        <div className="row between">
          <Link className="link" to="/tasks">Open task workspace<ArrowRight size={14} /></Link>
          {task.verification && <Link className="link" to="/verification">Inspect verification<ArrowRight size={14} /></Link>}
        </div>
      </Card>

      <Card className="desk">
        <h2>Backend health</h2>
        <ul className="lines">
          {[
            [CircleCheck, 'Orchestrator', 'FastAPI state machine'],
            [ShieldCheck, 'SymPy Auditor', 'Independent math check'],
            [KeyRound, 'Auditor key', auditorKey ? `Pinned · ${auditorKey.key_id}` : 'Not configured'],
            [Database, 'Persistence', 'MongoDB Atlas'],
            [Cpu, 'Agent runtime', agentMode === 'groq' ? 'Backend-managed Groq' : 'Deterministic mock'],
            [Radio, 'Audit stream', `${events.length} persisted events`],
          ].map(([Icon, name, desc]) => {
            const I = Icon as typeof Cpu
            return <li key={name as string} className="row top-align">
              <I size={15} className="muted" style={{ marginTop: 3 }} />
              <div><b>{name as string}</b><small>{desc as string}</small></div>
            </li>
          })}
        </ul>
      </Card>
    </div>

    <div className="split">
      <Card>
        <div className="row between">
          <div><h2>Recent activity</h2><small>Latest persisted UTC events</small></div>
          <Link className="link" to="/audit">Full audit log<ArrowRight size={14} /></Link>
        </div>
        <ul className="lines">
          {events.slice(-6).reverse().map(e => <li key={e.id} className="row between top-align">
            <div className="row top-align">
              <code className="muted tabular">{e.time.slice(11, 19)}</code>
              <div><b>{e.label}</b><small>{e.actor} · <code>{e.reason ?? e.type}</code></small></div>
            </div>
            <Chip tone={statusTone(e.status)}>{e.status}</Chip>
          </li>)}
          {!events.length && <li className="muted">No activity yet. Create or start a worksheet task to begin.</li>}
        </ul>
      </Card>

      <div className="stack">
        <Card className="desk">
          <h2>Verification snapshot</h2>
          <div className="grid" style={{ '--n': 3 } as React.CSSProperties}>
            <div className="tile good-box"><div className="num goodtext">{passed}</div><small>Passed</small></div>
            <div className="tile bad-box"><div className="num redtext">{failed}</div><small>Failed</small></div>
            <div className="tile"><div className="num">{pendingAudit}</div><small>Pending</small></div>
          </div>
        </Card>

        <Card>
          <div className="row between">
            <h2>Security posture</h2>
            <Link className="link" to="/security">Security center<ArrowRight size={14} /></Link>
          </div>
          {attackReports.length
            ? <ul className="lines">{attackReports.slice(0, 3).map(report =>
              <li key={report.id}>
                <div className="row between"><b>{report.name}</b><Chip tone={statusTone(report.outcome)}>{report.outcome}</Chip></div>
                <small><code>{report.reasonCode}</code> · {report.reputationImpact}</small>
              </li>)}</ul>
            : <p className="muted">No security scenarios run yet.</p>}
        </Card>
      </div>
    </div>
  </Page>
}
