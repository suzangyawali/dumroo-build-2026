import { Fragment, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, ChevronDown, Plus, ShieldCheck } from 'lucide-react'
import { useStore, isActive } from '../store'
import { progress, reached, stages, statusLabel } from '../task'
import { Card, Chip, Facts, Modal, Page, statusTone } from '../ui'

type TaskTab = 'pipeline' | 'discovery' | 'messages'

export default function Tasks() {
  const { task, createTask, togglePause, cancel, approve, messages, discovery, agentMode, auto, workflowError, retryStage } = useStore()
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
  const list = stages(task)
  const p = progress(task.status)
  const taskMessages = messages.filter(message => message.taskId === task.id)
  const writerId = task.assignments.writer || 'Writer pending discovery'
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
    title="Tasks"
    mobileTitle="Task details"
    back="/"
    sub="Create math worksheets, track Planner → Writer → Solver → Auditor progression, and manage human controls."
    actions={<button className="btn primary" onClick={() => setShowCreate(open => !open)}>
      <Plus size={15} />{showCreate ? 'Hide new worksheet' : 'New worksheet'}
    </button>}
  >
    {showCreate && <Card id="create-worksheet">
      <div className="row between">
        <div><h2>Create worksheet</h2><small>Set task parameters; Planner automatically selects eligible Writer and Solver agents.</small></div>
        {task.id !== 'TASK-000' && <button type="button" className="btn sm" onClick={() => setShowCreate(false)}>Close</button>}
      </div>
      <form className="stack" onSubmit={submit}>
        <div className="grid">
          <label className="field">Topic<input name="topic" defaultValue="linear equations" /><small>2–120 characters (e.g., linear equations).</small></label>
          <label className="field">Difficulty<select name="difficulty"><option>Beginner</option><option>Intermediate</option><option>Advanced</option></select><small>Beginner (1–9), Intermediate (10–25), Advanced (26–50).</small></label>
          <label className="field">Question count<input name="count" type="number" min={1} max={20} defaultValue={5} required /><small>1 to 20 questions.</small></label>
          <div className="field">Issuer<div className="tile row between"><code>TEACHER-001</code><Chip tone="good">Approved</Chip></div><small>Eligible for verification & scoring.</small></div>
        </div>
        <div className="grid">
          {[['Linear', 'One-variable linear equations'], ['Quadratic', 'Integer-root quadratic equations']].map(([v, d]) =>
            <label className="check" key={v}><input type="checkbox" name="types" value={v} defaultChecked /><span>{v}<small>{d}</small></span></label>)}
        </div>
        {error && <div className="tile bad-box" role="alert"><small className="redtext">{error}</small></div>}
        <div className="row between">
          <small>Execution mode: <b>{agentMode}</b></small>
          <button className="btn primary">Create & start task</button>
        </div>
      </form>
    </Card>}

    <Card>
      <div className="row between top-align">
        <div>
          <small><code>{task.id}</code> · Issued by <code>TEACHER-001</code></small>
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
        ['Difficulty', task.difficulty],
        ['Questions', task.count],
        ['Mode', agentMode === 'groq' ? 'Backend Groq' : 'Deterministic mock'],
      ]} />

      {task.cancellationEnforced && <div className="tile bad-box" role="status">
        <b>Cancellation enforced by backend.</b> Further workflow steps and signed broker messages are rejected with <code>TASK_CANCELLED</code>.
      </div>}
    </Card>

    <div className="row between">
      <div className="tabs" role="tablist" aria-label="Task views">
        <button type="button" role="tab" aria-selected={tab === 'pipeline'} className={`tab ${tab === 'pipeline' ? 'active' : ''}`} onClick={() => setTab('pipeline')}>
          Pipeline & work
        </button>
        <button type="button" role="tab" aria-selected={tab === 'discovery'} className={`tab ${tab === 'discovery' ? 'active' : ''}`} onClick={() => setTab('discovery')}>
          Partner discovery <Chip>{discovery.length}</Chip>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'messages'} className={`tab ${tab === 'messages' ? 'active' : ''}`} onClick={() => setTab('messages')}>
          Messages <Chip>{taskMessages.length}</Chip>
        </button>
      </div>
      {task.verification && <Link className="link" to="/verification">Open verification detail<ArrowRight size={14} /></Link>}
    </div>

    {tab === 'pipeline' && <div className="stack">
      <div className="stages desk">{list.map((s, i) => <Fragment key={s.role}>
        {i > 0 && <ArrowRight size={16} className="muted" />}
        <div className={`card tile ${s.live ? 'live' : ''}`}>
          <div className="row between"><small>Step {i + 1}</small><Chip tone={statusTone(s.state)}>{s.state}</Chip></div>
          <h3>{s.id}</h3>
          <small>{s.role} · {s.skill}</small>
        </div>
      </Fragment>)}</div>

      <Card className="mob">
        <ol className="stack">{list.map((s, i) => <li key={s.role} className="row between">
          <div className="row"><span className="avatar">{i + 1}</span><div><b>{s.id}</b><small>{s.role}</small></div></div>
          <Chip tone={statusTone(s.state)}>{s.state}</Chip>
        </li>)}</ol>
      </Card>

      {task.plan && <Card>
        <div className="row between"><h2>{task.plan.title}</h2><Chip tone="info">Planner plan</Chip></div>
        <p className="muted">{task.plan.summary}</p>
        <ol className="lines">{task.plan.steps.map((step, idx) => <li key={`${idx}-${step}`}>{idx + 1}. {step}</li>)}</ol>
      </Card>}

      <div className="grid">
        <Card>
          <div className="row between"><h2>Worksheet questions</h2><Chip>{task.questions.length} item(s)</Chip></div>
          <small>Question-only payload exposed to Solver; answer key stays Auditor-only until release.</small>
          {written && task.questions.length
            ? <ul className="lines">{task.questions.map((q, i) => <li key={`${i}-${q}`} className="row between">
              <small>Q{i + 1}</small><code>{q}</code>
            </li>)}</ul>
            : <p className="muted">Waiting for Writer stage.</p>}
        </Card>

        <Card>
          <div className="row between">
            <h2>Solver submission</h2>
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
            <h2>Task outcome</h2>
            <p className="muted">{task.status === 'COMPLETED' ? 'Worksheet approved and answer key released.' : task.status === 'CANCELLED' ? 'Cancelled by teacher; nothing will be scored or released.' : task.status === 'FAILED' ? 'Verification failed; worksheet held back.' : task.status === 'AWAITING_APPROVAL' ? 'Verification passed; waiting for teacher approval.' : 'Workflow in progress.'}</p>
          </div>
          {readyToApprove && <button className="btn primary" onClick={approve}><ShieldCheck size={15} />Approve release</button>}
        </div>
      </Card>
    </div>}

    {tab === 'discovery' && <Card>
      <div className="row between">
        <div><h2>Automatic partner discovery</h2><small>Planner filters for active keys, availability, capabilities, and permissions before ranking.</small></div>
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
      <div className="grid">
        {[[writerId, 'WR', 'Create questions & private key'], [solverId, 'SV', 'Read questions only & submit answers']].map(([id, k, d]) =>
          <div className="tile" key={id}>
            <div className="row between"><b>{id}</b><Chip tone={reached(task, 'ASSIGNED') ? 'info' : 'soft'}>{reached(task, 'ASSIGNED') ? `Scoped ${k} grant` : 'Pending'}</Chip></div>
            <small>{d} · {task.status === 'CANCELLED' ? 'Revoked' : active ? '10-minute backend grant' : 'Closed'}</small>
          </div>)}
      </div>
    </Card>}

    {tab === 'messages' && <Card>
      <div className="row between">
        <div><h2>Communication timeline</h2><small>Persisted orchestration & signed broker messages for {task.id}.</small></div>
        <Chip>{taskMessages.length} message(s)</Chip>
      </div>
      {taskMessages.length
        ? <div className="table" tabIndex={0}><table>
          <thead><tr><th>Route</th><th>Summary</th><th>Nonce</th><th>Status</th><th>Time</th></tr></thead>
          <tbody>{taskMessages.map(m => <tr key={m.id}>
            <td><code>{m.from}</code> → <code>{m.to}</code></td>
            <td className="wrap"><b>{m.summary}</b><small>{m.details}</small></td>
            <td><code>{m.nonce}</code></td>
            <td><Chip tone={statusTone(m.status)}>{m.status}</Chip></td>
            <td><code className="tabular">{m.time.slice(11, 19)}</code></td>
          </tr>)}</tbody>
        </table></div>
        : <p className="muted">No messages recorded for {task.id} yet.</p>}
    </Card>}

    <details className="disclosure">
      <summary><span>Workflow isolation & backend execution notes</span><ChevronDown size={15} /></summary>
      <small>State transitions, grants, artifacts, SymPy verification, and receipt signing run server-side. In Groq mode, prompts are sent to Groq by the backend; roles do not hold independent agent keys.</small>
    </details>

    {confirm && <Modal title={`Cancel ${task.id}?`} onClose={() => setConfirm(false)}>
      <p>The backend enforces cancellation immediately and rejects subsequent transitions, broker messages, scoring, and release.</p>
      <div className="row between"><button className="btn" onClick={() => setConfirm(false)}>Keep task</button><button className="btn danger" onClick={() => { cancel(); setConfirm(false) }}>Cancel task</button></div>
    </Modal>}
  </Page>
}
