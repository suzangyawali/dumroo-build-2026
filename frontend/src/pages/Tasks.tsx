import { Fragment, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, ChevronDown, Plus, ShieldCheck } from 'lucide-react'
import { useStore, isActive } from '../store'
import { progress, reached, stages, statusLabel } from '../task'
import { Card, Chip, Facts, Modal, Page, statusTone } from '../ui'

type TaskTab = 'pipeline' | 'discovery' | 'grants' | 'messages'

export default function Tasks() {
  const {
    task, agents, taskAssignments, createTask, togglePause, cancel, approve,
    messages, discovery, agentMode, auto, workflowError, retryStage, sessionActor,
  } = useStore()
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState('')
  const [showCreate, setShowCreate] = useState(task.id === 'TASK-000')
  const [tab, setTab] = useState<TaskTab>('pipeline')

  const active = isActive(task)
  const controlsAvailable = active && task.status !== 'AWAITING_APPROVAL'
  const stalled = active && !task.paused && !auto && task.status !== 'AWAITING_APPROVAL'
  const readyToApprove = task.status === 'AWAITING_APPROVAL' && task.verification === 'PASS'
  const written = task.questions.length > 0 || reached(task, 'RUNNING')
  const submitted = task.solverAnswers.length > 0 || reached(task, 'VERIFYING')
  const list = stages(task, agents)
  const p = progress(task.status)
  const taskMessages = messages.filter(message => message.taskId === task.id)
  const solverId = task.assignments.solver || 'Solver pending discovery'

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const types = f.getAll('types').map(String)
    const topic = String(f.get('topic')).trim()
    if (!topic || !types.length) return setError('Enter a topic and choose at least one equation type.')
    setError('')
    try {
      await createTask({ topic, types, difficulty: String(f.get('difficulty')), count: Number(f.get('count')) })
      setShowCreate(false)
      setTab('pipeline')
      window.scrollTo(0, 0)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The backend could not create the task.')
    }
  }

  return <Page
    title="Agent collaborations"
    mobileTitle="Tasks"
    back="/"
    sub="Autonomous 3-agent task demonstration (Planner → Writer → Solver → SymPy Auditor) with scoped grants and human controls."
    actions={<button className="btn primary" onClick={() => setShowCreate(open => !open)}>
      <Plus size={15} />{showCreate ? 'Hide task builder' : 'New collaboration task'}
    </button>}
  >
    {showCreate && <Card id="create-worksheet">
      <div className="row between">
        <div>
          <h2>Launch verifiable collaboration task</h2>
          <small>Demo task domain: single-variable algebra. Specify constraints; Planner selects eligible Writer and Solver automatically.</small>
        </div>
        {task.id !== 'TASK-000' && <button type="button" className="btn sm" onClick={() => setShowCreate(false)}>Close</button>}
      </div>
      <form className="stack" onSubmit={submit}>
        <div className="grid">
          <label className="field">Task topic<input name="topic" defaultValue="linear equations" /><small>2–120 characters (e.g., linear equations).</small></label>
          <label className="field">Complexity<select name="difficulty"><option>Beginner</option><option>Intermediate</option><option>Advanced</option></select><small>Beginner (1–9), Intermediate (10–25), Advanced (26–50).</small></label>
          <label className="field">Item count<input name="count" type="number" min={1} max={20} defaultValue={5} required /><small>1 to 20 problems.</small></label>
          <div className="field">Requester<div className="tile row between"><code>{sessionActor || 'TEACHER-001'}</code><Chip tone="good">Approved issuer</Chip></div><small>Authenticated requester account · eligible for receipts.</small></div>
        </div>
        <div className="grid">
          {[['Linear', 'One-variable linear equations'], ['Quadratic', 'Integer-root quadratic equations']].map(([v, d]) =>
            <label className="check" key={v}><input type="checkbox" name="types" value={v} defaultChecked /><span>{v}<small>{d}</small></span></label>)}
        </div>
        {error && <div className="tile bad-box" role="alert"><small className="redtext">{error}</small></div>}
        <div className="row between">
          <small>Backend runtime: <b>{agentMode}</b></small>
          <button className="btn primary">Create & start collaboration</button>
        </div>
      </form>
    </Card>}

    <Card>
      <div className="row between top-align">
        <div>
          <small><code>{task.id}</code> · Requester: <code>{task.issuerId ?? (sessionActor || 'TEACHER-001')}</code></small>
          <h2>{task.title}</h2>
        </div>
        <div className="row task-controls">
          <Chip tone={statusTone(statusLabel(task))}>{statusLabel(task)}</Chip>
          {stalled && <button className="btn primary sm" onClick={retryStage}>Retry stage</button>}
          {readyToApprove && <button className="btn primary sm" onClick={approve}><ShieldCheck size={14} />Approve release</button>}
          <button className="btn sm" onClick={togglePause} disabled={!controlsAvailable}>{task.paused ? 'Resume' : 'Pause'}</button>
          <button className="btn danger sm" onClick={() => setConfirm(true)} disabled={!controlsAvailable}>Cancel</button>
        </div>
      </div>

      {workflowError && active && <div className="note-banner bad-box" role="alert">
        <div><b>Stage failed to advance:</b> {workflowError}</div>
        <button className="btn primary sm" onClick={retryStage}>Retry stage</button>
      </div>}

      <div>
        <div className="row between" style={{ marginBottom: 6 }}>
          <small>{p.label}</small>
          <small className="tabular"><b>{p.percent}%</b></small>
        </div>
        <div className={`bar ${task.status === 'COMPLETED' ? 'good' : task.status === 'FAILED' || task.status === 'CANCELLED' ? 'bad' : ''}`}>
          <i style={{ width: `${p.percent}%` }} />
        </div>
      </div>

      <Facts className="four" items={[
        ['Topic', task.topic || '—'],
        ['Complexity', task.difficulty],
        ['Items', task.count],
        ['Runtime', agentMode === 'groq' ? 'Backend Groq roles' : 'Deterministic mock roles'],
      ]} />

      {task.cancellationEnforced && <div className="tile bad-box" role="status">
        <b>Cancellation enforced by backend.</b> Task grants are revoked and later broker messages or receipts are rejected with <code>TASK_CANCELLED</code> / <code>GRANT_REVOKED</code>.
      </div>}
    </Card>

    <div className="row between">
      <div className="tabs" role="tablist" aria-label="Collaboration views">
        <button type="button" role="tab" aria-selected={tab === 'pipeline'} className={`tab ${tab === 'pipeline' ? 'active' : ''}`} onClick={() => setTab('pipeline')}>
          Pipeline & artifacts
        </button>
        <button type="button" role="tab" aria-selected={tab === 'discovery'} className={`tab ${tab === 'discovery' ? 'active' : ''}`} onClick={() => setTab('discovery')}>
          Discovery <Chip>{discovery.length}</Chip>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'grants'} className={`tab ${tab === 'grants' ? 'active' : ''}`} onClick={() => setTab('grants')}>
          Scoped grants <Chip>{taskAssignments.length}</Chip>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'messages'} className={`tab ${tab === 'messages' ? 'active' : ''}`} onClick={() => setTab('messages')}>
          Messages <Chip>{taskMessages.length}</Chip>
        </button>
      </div>
      {task.verification && <Link className="link" to="/verification">Inspect receipts & SymPy audit<ArrowRight size={14} /></Link>}
    </div>

    {tab === 'pipeline' && <div className="stack">
      <div className="stages desk">{list.map((s, i) => <Fragment key={s.role}>
        {i > 0 && <ArrowRight size={16} className="muted" />}
        <div className={`card tile ${s.live ? 'live' : ''}`}>
          <div className="row between"><small>Agent {i + 1} · {s.role}</small><Chip tone={statusTone(s.state)}>{s.state}</Chip></div>
          <h3>{s.name}</h3>
          <code>{s.id}</code>
          <small>{s.skill}</small>
        </div>
      </Fragment>)}</div>

      <Card className="mob">
        <ol className="stack">{list.map((s, i) => <li key={s.role} className="row between">
          <div className="row"><span className="avatar">{i + 1}</span><div><b>{s.name}</b><small><code>{s.id}</code> · {s.role}</small></div></div>
          <Chip tone={statusTone(s.state)}>{s.state}</Chip>
        </li>)}</ol>
      </Card>

      {task.plan && <Card>
        <div className="row between"><h2>{task.plan.title}</h2><Chip tone="info">Planner output</Chip></div>
        <p className="muted">{task.plan.summary}</p>
        <ol className="lines">{task.plan.steps.map((step, idx) => <li key={`${idx}-${step}`}>{idx + 1}. {step}</li>)}</ol>
      </Card>}

      <div className="grid">
        <Card>
          <div className="row between"><h2>Writer problem artifact</h2><Chip>{task.questions.length} item(s)</Chip></div>
          <small>Question-only payload visible to Solver; reference answer key stays hidden in an Auditor-only artifact.</small>
          {written && task.questions.length
            ? <ul className="lines">{task.questions.map((q, i) => <li key={`${i}-${q}`} className="row between">
              <small>Q{i + 1}</small><code>{q}</code>
            </li>)}</ul>
            : <p className="muted">Waiting for Writer stage.</p>}
        </Card>

        <Card>
          <div className="row between">
            <h2>Solver output</h2>
            <Chip tone={task.verification ? statusTone(task.verification) : 'soft'}>{task.verification ?? 'PENDING'}</Chip>
          </div>
          <small>Assigned Solver: <code>{solverId}</code></small>
          {submitted && task.solverAnswers.length
            ? <ul className="lines">{task.solverAnswers.map((answer, index) => {
              const vr = task.verificationResults?.[index]
              return <li className="row between" key={index}>
                <span><small style={{ display: 'inline', marginRight: 8 }}>A{index + 1}</small><code>{answer || 'Empty'}</code></span>
                {vr && <Chip tone={statusTone(vr.status)}>{vr.status}</Chip>}
              </li>
            })}</ul>
            : <p className="muted">Waiting for Solver stage.</p>}
        </Card>
      </div>

      <Card>
        <div className="row between">
          <div>
            <h2>Human release status</h2>
            <p className="muted">{task.status === 'COMPLETED' ? 'Task output approved and released.' : task.status === 'CANCELLED' ? 'Cancelled by operator; nothing will be scored or released.' : task.status === 'FAILED' ? 'Verification failed; output held back.' : task.status === 'AWAITING_APPROVAL' ? 'SymPy verification passed; awaiting human approval.' : 'Workflow in progress.'}</p>
          </div>
          {readyToApprove && <button className="btn primary" onClick={approve}><ShieldCheck size={15} />Approve release</button>}
        </div>
      </Card>
    </div>}

    {tab === 'discovery' && <Card>
      <div className="row between">
        <div>
          <h2>Autonomous partner discovery</h2>
          <small>{task.discoverySnapshot ? `Captured automatically at ${task.id} assignment time.` : 'Live Planner ranking preview across registered agents.'}</small>
        </div>
        <Chip tone="info">Distinct Writer & Solver enforced</Chip>
      </div>
      <div className="grid">
        {(['Writer', 'Solver'] as const).map(role => <div className="tile" key={role}>
          <h3>{role} candidates</h3>
          <ul className="lines">{discovery.filter(c => c.role === role).map(c => <li key={c.agentId}>
            <div className="row between"><b>{c.agentId}</b><Chip tone={statusTone(c.decision)}>{c.decision}</Chip></div>
            <small className="tabular">Capability {(c.capabilityFit * 100).toFixed(0)}% · Rep {c.skillReputation.toFixed(3)} · Rank {c.matchScore.toFixed(3)}</small>
            <small>{c.reason}</small>
          </li>)}</ul>
          {!discovery.some(c => c.role === role && c.decision === 'Selected automatically') && <p className="redtext">No eligible {role} found.</p>}
        </div>)}
      </div>
    </Card>}

    {tab === 'grants' && <Card>
      <div className="row between">
        <div><h2>Task-scoped permission grants</h2><small>Short-lived grants issued by the backend for {task.id}; revoked immediately on cancel.</small></div>
        <Chip>{taskAssignments.length} grant(s)</Chip>
      </div>
      {taskAssignments.length
        ? <div className="table" tabIndex={0}><table>
          <thead><tr><th>Agent</th><th>Role</th><th>Grant ID</th><th>Allowed actions</th><th>Status</th><th>Expires (UTC)</th></tr></thead>
          <tbody>{taskAssignments.map(g => <tr key={g.grantId} className={g.status === 'revoked' ? 'flag' : ''}>
            <td><code>{g.agentId}</code></td>
            <td>{g.role}</td>
            <td><code>{g.grantId}</code></td>
            <td><span className="row">{g.allowedActions.map(act => <Chip key={act} tone="line"><code>{act}</code></Chip>)}</span></td>
            <td><Chip tone={statusTone(g.status)}>{g.status}</Chip></td>
            <td><code className="tabular">{g.expiresAt ? g.expiresAt.slice(0, 19).replace('T', ' ') : '—'}</code></td>
          </tr>)}</tbody>
        </table></div>
        : <p className="muted">No task grants issued yet. Grants are created when discovery completes (<code>ASSIGNED</code>).</p>}
    </Card>}

    {tab === 'messages' && <Card>
      <div className="row between">
        <div><h2>Agent communication timeline</h2><small>Shows backend-managed role handoffs and cryptographically signed broker envelopes for {task.id}.</small></div>
        <Chip>{taskMessages.length} message(s)</Chip>
      </div>
      {taskMessages.length
        ? <div className="table" tabIndex={0}><table>
          <thead><tr><th>Route</th><th>Channel</th><th>Summary</th><th>Nonce</th><th>Status</th><th>Time</th></tr></thead>
          <tbody>{taskMessages.map(m => <tr key={m.id}>
            <td><code>{m.from}</code> → <code>{m.to}</code></td>
            <td><Chip tone={m.channel === 'signed-broker' ? 'good' : 'soft'}>{m.channel === 'signed-broker' ? 'Signed broker' : 'Backend orchestration'}</Chip></td>
            <td className="wrap"><b>{m.summary}</b><small>{m.details}</small></td>
            <td><code>{m.nonce}</code></td>
            <td><Chip tone={statusTone(m.status)}>{m.status}</Chip></td>
            <td><code className="tabular">{m.time.slice(11, 19)}</code></td>
          </tr>)}</tbody>
        </table></div>
        : <p className="muted">No messages recorded for {task.id} yet.</p>}
    </Card>}

    <details className="disclosure">
      <summary><span>Backend execution & isolation boundary</span><ChevronDown size={15} /></summary>
      <small>
        State transitions, task grants, artifact visibility (question-only Solver input), SymPy verification, and Ed25519 receipt signing run server-side.
        Built-in {agentMode} role steps run inside the FastAPI backend (`backend-orchestration`), while external Ed25519 agents submit signed envelopes to <code>/api/v1/internal/messages</code> (`signed-broker`).
      </small>
    </details>

    {confirm && <Modal title={`Cancel ${task.id}?`} onClose={() => setConfirm(false)}>
      <p>The backend revokes task grants immediately and rejects subsequent transitions, signed broker messages, scoring, and release.</p>
      <div className="row between"><button className="btn" onClick={() => setConfirm(false)}>Keep task</button><button className="btn danger" onClick={() => { cancel(); setConfirm(false) }}>Cancel task</button></div>
    </Modal>}
  </Page>
}
