import { Fragment } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, CircleCheck, Cpu, Database, Play, Radio, ShieldCheck } from 'lucide-react'
import { useStore, isActive } from '../store'
import { Card, Chip, Page } from '../ui'
import { progress, stages, statusLabel } from '../task'

export default function Overview() {
  const { task, events, completed, agents, attackReports, reputationEvents, startDemo } = useStore()
  const p = progress(task.status)
  const auditEvents = events.filter(event => event.type === 'AUDIT_PASSED' || event.type === 'AUDIT_FAILED')
  const passed = auditEvents.filter(event => event.type === 'AUDIT_PASSED').length
  const failed = auditEvents.filter(event => event.type === 'AUDIT_FAILED').length
  const pending = Math.max(0, isActive(task) ? 1 : 0)
  const canStart = !isActive(task) || task.status === 'CREATED' && !events.some(event => event.taskId === task.id && ['TASK_CREATED', 'TASK_STARTED'].includes(event.type))
  const stats = [
    ['Registered agents', agents.length, 'Synthetic profiles in this browser session'],
    ['Active tasks', pending, 'One local task at most · synthetic state'],
    ['Completed tasks', completed, 'Records in this synthetic demo workspace'],
    ['Reputation events', reputationEvents.length, 'Only local simulation runs · synthetic evidence'],
  ]
  return <Page title="Network overview" mobileTitle="Overview">
    <div className="row between muted"><span>Controlled demo · synthetic test data only</span>
      <button className="btn primary" disabled={!canStart} onClick={startDemo}><Play size={15} />{task.status === 'CREATED' ? 'Start local simulation' : isActive(task) ? 'Simulation running' : 'Start new local task'}</button></div>
    <div className="grid two mob">{[['Local orchestrator', 'Browser simulation only'], ['Agent inference', 'Not connected']].map(([a, b]) => <Card key={a}><b>{a}</b><small>{b}</small></Card>)}</div>
    <div className="grid four" style={{ '--n': 4 } as React.CSSProperties}>
      {stats.map(([l, v, d]) => <Card key={l}><h3>{l}</h3><div className="num">{v}</div><small className="desk">{d}</small></Card>)}
    </div>
    <div className="split">
      <Card>
        <div className="row"><h2>Current collaboration</h2><Chip tone="solid">{statusLabel(task)}</Chip></div>
        <div className="muted desk">Synthetic three-agent workflow · no agents contacted</div>
        <div><h3>{task.id} · {task.title}</h3><div className="muted">{task.count} questions · {p.label}</div></div>
        <div className="row between"><small>Workflow progress</small><small>{p.percent}%</small></div>
        <div className="bar" role="progressbar" aria-valuenow={p.percent} aria-label="Workflow progress"><i style={{ width: `${p.percent}%` }} /></div>
        <div className="stages desk">{stages(task).map((s, i) => <Fragment key={s.role}>
          {i > 0 && <ArrowRight size={16} />}
          <div className="tile">
            <div className="row between"><h3>{s.role}</h3><Chip tone={s.live ? 'solid' : 'soft'}>{s.state}</Chip></div>
            <div>{s.name}</div><code>{s.id}</code><small>Skill: {s.skill}</small>
          </div></Fragment>)}</div>
        <ul className="mob stack"><li><h3>Agent stages</h3></li>{stages(task).map(s => <li key={s.role} className="row between"><div><b>{s.role}</b><small><code>{s.id}</code></small></div><span className="muted">{s.state}</span></li>)}</ul>
        <hr />
        <div className="row between"><small>Task details include progress and message history</small><Link className="link" to="/tasks">View task details<ArrowRight size={15} /></Link></div>
      </Card>
      <Card className="desk">
        <h2>Local simulation status</h2><div className="muted">Browser state only · no live services connected</div>
        <ul className="lines">{[[CircleCheck, 'Workflow control', 'Simulated locally'], [ShieldCheck, 'Auditor result', 'Browser arithmetic only'], [Database, 'Data storage', 'In-memory session state'], [Cpu, 'Agent execution', 'Not connected'], [Radio, 'Activity log', 'Local state changes']].map(([Icon, n, s]) => {
          const I = Icon as typeof Cpu
          return <li key={n as string} className="row top-align"><I size={16} /><div><b>{n as string}</b><small>{s as string} · demo status</small></div></li>
        })}</ul>
      </Card>
    </div>
    <div className="split">
      <Card>
        <h2>Recent activity</h2><div className="muted">Demo events · UTC</div>
        <ul className="lines">{events.slice(-5).reverse().map((e, i) => <li key={i} className="row between top-align">
          <div className="row top-align"><code className="muted">{e.time.slice(11, 19)}</code><div><b>{e.label}</b><small>{e.actor} · {e.reason ?? e.type}</small></div></div>
        <Chip tone={e.status === 'REJECTED' ? 'bad' : 'soft'}>{e.status}</Chip></li>)}
        {!events.length && <li className="muted">No activity yet. Submit a worksheet task to begin the local collaboration simulation.</li>}</ul>
      </Card>
      <div className="stack">
        <Card className="desk">
          <h2>Verification snapshot</h2><div className="muted">Only task audit events recorded in this session</div>
          <div className="grid" style={{ '--n': 3 } as React.CSSProperties}>{[[passed, 'Pass'], [failed, 'Fail'], [Math.max(0, pending - passed - failed), 'Pending']].map(([n, l]) =>
            <div className="tile" key={l}><div className={`num ${l === 'Fail' ? 'redtext' : ''}`}>{n}</div><small style={{ fontSize: 11 }}>{l}</small></div>)}</div>
          <small>Results are browser-side simulations, not evidence from a live verifier.</small>
        </Card>
        <Card>
          <h2>Security demonstrations</h2>
          {attackReports.length
            ? <ul className="lines">{attackReports.slice(0, 3).map(report =>
              <li key={report.id}><div className="row between"><b>{report.name}</b><Chip tone={report.outcome === 'DETECTED' || report.outcome === 'FAILED' ? 'bad' : 'info'}>{report.outcome}</Chip></div><small>{report.reasonCode} · {report.reputationImpact}</small></li>)}</ul>
            : <p className="muted">No attack simulations have been run in this session.</p>}
          <Link className="link" to="/security">View security center<ArrowRight size={15} /></Link>
        </Card>
      </div>
    </div>
  </Page>
}
