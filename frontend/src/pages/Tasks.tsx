import { Fragment, useRef, useState, type FormEvent } from 'react'
import { ArrowRight } from 'lucide-react'
import { useStore, isActive } from '../store'
import { reached, stages, statusLabel } from '../task'
import { Card, Chip, Facts, Modal, Page } from '../ui'

const STEP = [
  ['task planning, algebra, partner discovery', 'local candidate filtering and ranking; scoped assignments recorded.'],
  ['algebra, linear, quadratic, question generation', 'questions generated locally; Solver receives a question-only synthetic payload.'],
  ['algebra solving, linear, quadratic', 'answers calculated from questions and compared in browser state.'],
]

export default function Tasks() {
  const { task, createTask, togglePause, cancel, messages, discovery } = useStore()
  const [confirm, setConfirm] = useState(false), [error, setError] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const active = isActive(task)
  const written = reached(task, 'RUNNING') || task.status === 'FAILED'
  const submitted = reached(task, 'VERIFYING') || task.status === 'FAILED'
  const list = stages(task)
  const writerId = task.assignments.writer || 'Writer pending discovery'
  const solverId = task.assignments.solver || 'Solver pending discovery'

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget), types = f.getAll('types').map(String), topic = String(f.get('topic')).trim()
    if (!topic || !types.length) return setError('Enter a topic and choose at least one equation type.')
    setError('')
    if (createTask({ topic, types, difficulty: String(f.get('difficulty')), count: Number(f.get('count')) })) window.scrollTo(0, 0)
  }
  const controls = <div className="row task-controls">
    <button className="btn" onClick={togglePause} disabled={!active}>{task.paused ? 'Resume' : 'Pause'}</button>
    <button className="btn danger" onClick={() => setConfirm(true)} disabled={!active}>Cancel</button></div>

  return <Page title="Tasks" mobileTitle="Task details" back="/">
    <div className="row between"><h2>Selected task</h2><button className="link" onClick={() => form.current?.scrollIntoView({ behavior: 'smooth' })}>Create worksheet</button></div>
    <Card>
      <div className="row between top-align"><div><small>{task.id} · Synthetic demo data</small><h2>{task.title}</h2></div><Chip tone="solid">{statusLabel(task)}</Chip></div>
      <div className="desk" style={{ display: 'flex', justifyContent: 'flex-end' }}>{controls}</div>
      <Facts className="mob" items={[['Topic', task.topic], ['Level', task.difficulty], ['Questions', task.count], ['Issuer', <code>TEACHER-001</code>]]} />
      <small className="desk">Issued by TEACHER-001 · Approved issuer</small>
      <hr className="desk" />
      <h3 className="desk">Task-scoped grants</h3>
      <div className="grid desk">{[[writerId, 'WR', 'Create questions · Submit private artifact'], [solverId, 'SV', 'Read questions only · Submit solution']].map(([id, k, d]) =>
        <div className="tile" key={id}><h3>{id}</h3>{reached(task, 'ASSIGNED') ? <><code>GRANT-T{task.id.slice(5)}-{k}-01</code><small>{d} · {active ? 'Expires 11:00 UTC' : 'Closed'}</small></> : <small>No grant issued yet</small>}</div>)}</div>
      <div className="tile"><b>Execution mode</b><p>This is a browser-only synthetic simulation. No external agents, broker, auditor, or backend are contacted.</p></div>
      <div className="mob tile bad-box">
        <h3>Task controls</h3><small>Local simulation only. Cancel stops later transitions and records a rejected late result.</small>
        {controls}
        {task.cancellationEnforced && <p role="status"><b>Cancellation enforced in local state.</b> See the rejected TASK_CANCELLED event in the audit history.</p>}
      </div>
    </Card>

    <Card className="worksheet-form" id="create-worksheet">
      <h2>Create worksheet</h2><div className="muted">Set the task requirements. Partner selection is handled automatically by the Planner.</div>
      <form ref={form} className="stack" onSubmit={submit}>
        <div className="grid">
          <label className="field">Topic<input name="topic" defaultValue="linear equations" /><small>Worksheet topic, such as linear equations.</small></label>
          <label className="field">Difficulty<select name="difficulty"><option>Beginner</option><option>Intermediate</option><option>Advanced</option></select><small>Choose a level for the generated problems.</small></label>
          <label className="field">Question count<input name="count" type="number" min={1} max={20} defaultValue={5} required /><small>Number of questions requested.</small></label>
          <div className="field">Issuer<div className="tile row"><code>TEACHER-001</code><Chip>Approved</Chip></div><small>Approved teacher tasks are eligible for verification.</small></div>
        </div>
        <h3>Allowed equation types</h3>
        <div className="grid">{[['Linear', 'One-variable linear equations.'], ['Quadratic', 'Supported one-variable quadratic equations.']].map(([v, d]) =>
          <label className="check" key={v}><input type="checkbox" name="types" value={v} defaultChecked /><span>{v}<small>{d}</small></span></label>)}</div>
        {error && <p className="redtext" role="alert">{error}</p>}
        <hr /><div className="row between"><small>Synthetic demo data · Planner discovers eligible agents automatically.</small><button className="btn primary">Create task</button></div>
      </form>
    </Card>

    <div className="row between"><h2 className="desk">Agent collaboration</h2><h2 className="mob">Workflow</h2><span className="desk"><Chip tone="info">Local broker simulation</Chip></span></div>
    <Card>
      <div className="row between"><h2>Automatic discovery and selection</h2><Chip tone="info">Planner selects · human does not pick agents</Chip></div>
      <p className="muted">Required Writer capabilities: algebra and question_generation. Required Solver capabilities: algebra_solving, linear and quadratic. The Planner first filters for active keys, availability, all required capabilities, and compatible task permissions.</p>
      <div className="grid">
        {(['Writer', 'Solver'] as const).map(role => <Card key={role}>
          <h3>{role} candidates</h3>
          <ul className="lines">{discovery.filter(candidate => candidate.role === role).map(candidate => <li key={candidate.agentId}>
            <div className="row between"><b>{candidate.agentId}</b><Chip tone={candidate.decision === 'Selected automatically' ? 'solid' : candidate.decision === 'Filtered out' ? 'bad' : 'line'}>{candidate.decision}</Chip></div>
            <small>Capability match {(candidate.capabilityFit * 100).toFixed(0)}% · skill reputation {candidate.skillReputation.toFixed(3)} · availability {candidate.availabilityScore ? 'Available' : 'Not available'}</small>
            <small>Rank {candidate.matchScore.toFixed(3)} · {candidate.reason}</small>
          </li>)}</ul>
          {!discovery.some(candidate => candidate.role === role && candidate.decision === 'Selected automatically') && <p className="redtext" role="status">No eligible {role} was found. The simulation cannot safely continue this role.</p>}
        </Card>)}
      </div>
      <small>Score weights are illustrative, not scientific. Hard permission and capability requirements cannot be offset by reputation.</small>
    </Card>
    <Card className="mob"><ol className="stack">{list.map((s, i) => <li key={s.role} className="row between"><div className="row"><span className="avatar" style={s.live ? { background: 'var(--navy)', color: '#fff' } : undefined}>{i + 1}</span><code><b>{s.id}</b></code></div><Chip tone={s.live ? 'solid' : 'soft'}>{s.state}</Chip></li>)}</ol></Card>
    <div className="stages desk">{list.map((s, i) => <Fragment key={s.role}>{i > 0 && <ArrowRight size={16} />}
      <div className="card tile">
        <small>Step {i + 1}</small><h3>{s.id}</h3><div className="muted">{s.role}</div>
        <Chip tone={s.live ? 'solid' : 'soft'}>{s.state}</Chip>
        <p>Capabilities: {STEP[i][0]}</p><small>Simulation: {STEP[i][1]}</small>
      </div></Fragment>)}</div>
    <details className="card" open={window.matchMedia('(min-width:761px)').matches}><summary><b>Automatic discovery rationale</b></summary>
      <p className="muted">{reached(task, 'ASSIGNED') ? `Planner-001 selected ${task.assignments.writer} and ${task.assignments.solver} after capability, active-key, availability and scoped-permission filtering. The teacher did not manually choose partners.` : 'Discovery has not finished for this task.'}</p></details>

    <div className="grid">
      <Card><h2>Worksheet preview</h2><small>Question-only payload available to the Solver · {task.questions.length} question(s)</small>
        {written ? task.questions.map((question, i) => <div className="tile" key={`${i}-${question}`}><small>Question {i + 1}</small><code>{question}</code></div>) : <p>The Writer has not submitted questions yet.</p>}
        <small>Only these questions are included in the simulated Solver payload. The local browser stores an answer key for the simulated Auditor; a real system needs backend-enforced isolation.</small></Card>
      <Card><h2>Solver submission</h2><small>{task.assignments.solver || 'Awaiting discovery'}</small>
        {submitted ? <><ul className="lines">{task.solverAnswers.map((answer, index) => <li className="row between" key={index}><b>Answer {index + 1}</b><code>{answer || 'No valid answer'}</code></li>)}</ul><p><b>Local comparison</b> <Chip tone={task.verification === 'FAIL' ? 'bad' : task.verification === 'PASS' ? 'info' : 'soft'}>{task.verification ?? 'PENDING'}</Chip></p>
          <p className="muted">Answers are calculated from the question payload in this browser simulation. The real system must independently verify them in a backend Auditor.</p></> : <Chip>Pending</Chip>}</Card>
    </div>

    <Card><h2>Communication timeline</h2><small>Messages are synthetic local records, not signed broker traffic.</small>
      {messages.filter(message => message.taskId === task.id).length
        ? <ul className="lines">{messages.filter(message => message.taskId === task.id).map(message => <li key={message.id}>
          <div className="row between"><b>{message.summary}</b><Chip tone={message.status === 'REJECTED' ? 'bad' : 'soft'}>{message.status}</Chip></div>
          <div>{message.from} → {message.to}</div>
          <small>{message.time} · nonce {message.nonce}</small>
          <small>{message.details}</small>
        </li>)}</ul>
        : <p className="muted">No messages yet. Start the local simulation to record Planner, Writer, Solver, broker, and Auditor messages here.</p>}
    </Card>

    <Card><div className="row"><h2>Final worksheet state</h2><Chip tone="solid">{statusLabel(task)}</Chip></div>
      <p>      {task.status === 'COMPLETED' ? 'The worksheet has been released.' : task.status === 'CANCELLED' ? 'This task was cancelled. Nothing will be scored or released.' : task.status === 'FAILED' ? 'Verification failed. The worksheet was not released.' : 'The final worksheet is not released until verification passes and the teacher approves it.'}</p></Card>

    {task.cancellationEnforced && <Card className="desk bad-box"><h3>Cancellation enforced</h3><p>Later local actions are blocked. A synthetic late result was rejected with TASK_CANCELLED; no remote request was in flight.</p></Card>}
    {confirm && <Modal title={`Cancel ${task.id}?`} onClose={() => setConfirm(false)}>
      <p>This local simulation records cancellation, blocks later transitions, and rejects a synthetic late result. No remote request is running.</p>
      <div className="row between"><button className="btn" onClick={() => setConfirm(false)}>Keep task</button><button className="btn danger" onClick={() => { cancel(); setConfirm(false) }}>Cancel task</button></div></Modal>}
  </Page>
}
