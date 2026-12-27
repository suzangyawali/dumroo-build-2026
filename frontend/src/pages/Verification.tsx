import { Link } from 'react-router-dom'
import { useStore } from '../store'
import { statusLabel } from '../task'
import { Card, Chip, Facts, Page } from '../ui'

export default function Verification() {
  const { task, events, reputationEvents, approve } = useStore()
  const audit = [...events].reverse().find(event => event.taskId === task.id && ['AUDIT_PASSED', 'AUDIT_FAILED'].includes(event.type))
  const started = events.some(event => event.taskId === task.id && event.type === 'AUDIT_STARTED')
  const passed = task.verification === 'PASS' && audit?.type === 'AUDIT_PASSED'
  const failed = task.verification === 'FAIL' && audit?.type === 'AUDIT_FAILED'
  const ready = task.status === 'AWAITING_APPROVAL' && passed
  const scoreEvents = reputationEvents.filter(event => event.taskId === task.id)
  const why = ready ? 'The local comparison passed. Approval releases this simulated worksheet only.'
    : failed ? 'Verification failed. Approval cannot override a failure, and the worksheet cannot be released.'
      : task.status === 'CANCELLED' ? 'Cancelled tasks receive no quality verdict or reputation update.'
        : task.status === 'COMPLETED' ? 'This simulated worksheet has been released.'
          : `No completed verification result. Current task state: ${statusLabel(task)}.`
  const release = <Card><div className="row between"><div><h3>Worksheet release</h3><small>{why}</small></div>
    <div className="row control-actions"><Link className="btn" to="/tasks">Return to task</Link><button className="btn primary" disabled={!ready} onClick={approve}>Approve worksheet release</button></div></div></Card>

  return <Page title="Auditor and Verification">
    <Card>
      <div className="row between top-align"><div><small>Selected task · local simulation</small><h2><code>{task.id}</code></h2><small>{task.title} · no backend verifier connected</small></div>
        <div className="row"><Chip tone="line">{statusLabel(task)}</Chip><Chip tone={passed ? 'info' : failed ? 'bad' : 'line'}>{passed ? 'SIMULATED PASS' : failed ? 'SIMULATED FAIL' : 'NO VERDICT'}</Chip></div></div>
      <hr />
      {audit ? <><div><small>Recorded local outcome</small><div className={`num ${failed ? 'redtext' : ''}`}>{task.verification}</div></div><p>{audit.details}</p><Facts items={[
        ['Reason code', <code>{audit.reason ?? 'Not recorded'} </code>],
        ['Audit actor', audit.actor],
        ['Task status', statusLabel(task)],
      ]} /></>
        : <p className="muted">{started ? 'The local comparison is in progress.' : task.status === 'CANCELLED' ? 'Cancelled before verification; no score is changed.' : 'The Auditor has not run. Submit a task and let the local workflow progress to verification.'}</p>}
      <p className="muted"><b>Boundary:</b> the browser runs a small arithmetic comparison only. It does not execute Pydantic, SymPy, cryptographic receipt signing, or an independent backend audit.</p>
    </Card>
    <h2>Local verification details</h2>
    <div className="grid">
      <Card><h3>Stage 1 · payload structure</h3><small>Simulated output contract</small>
        <Facts className="one" items={[
          ['Questions generated', task.questions.length ? `${task.questions.length} question(s)` : 'No questions yet'],
          ['Required values present', task.questions.length ? 'Question and local answer-key arrays generated' : 'Not run'],
          ['Pydantic schema validation', 'Not implemented in this frontend'],
          ['Outcome', task.questions.length ? <Chip tone="info">Synthetic data shape only</Chip> : <Chip>Pending</Chip>],
        ]} /></Card>
      <Card><h3>Stage 2 · answer comparison</h3><small>Browser-only deterministic arithmetic</small>
        {task.questions.length
          ? <ul className="lines">{task.questions.map((question, index) => <li key={`${index}-${question}`}>
            <div className="row between"><code>{question}</code><Chip tone={task.verification === 'FAIL' ? 'bad' : task.verification === 'PASS' ? 'info' : 'line'}>{task.verification ?? 'PENDING'}</Chip></div>
            <small>Local Solver answer: {task.solverAnswers[index] || 'Not submitted'} · local answer key: {audit ? task.answerKey[index] : 'Hidden until audit completes'}</small>
          </li>)}</ul>
          : <p className="muted">Questions appear when the Writer stage runs.</p>}
        <small>No SymPy execution or independent worker is connected.</small></Card>
    </div>
    <Card><div className="row between"><h2>Contribution and reputation attribution</h2><Link className="link" to="/reputation">View reputation history</Link></div>
      {scoreEvents.length
        ? <div className="grid">{scoreEvents.map(event => <div className="tile" key={event.id}>
          <div className="row between"><b>{event.agentId}</b><Chip tone={event.outcome === 'FAIL' ? 'bad' : 'info'}>{event.outcome} · {event.skill}</Chip></div>
          <Facts items={[
            ['Task ID', <code>{event.taskId}</code>], ['Score change', <code>{event.before.toFixed(3)} → {event.after.toFixed(3)}</code>],
            ['Reason', event.reason], ['Receipt reference', <code>{event.receiptId}</code>],
          ]} /><small>This receipt reference is synthetic and not signed or independently verifiable.</small>
        </div>)}</div>
        : <p className="muted">No reputation event was recorded for this task. Cancellation or an unfinished audit does not change reputation.</p>}
    </Card>
    {task.status === 'COMPLETED' && audit && <Card><div className="row between"><h2>Answer key · teacher view after audit</h2><Chip tone="line">Local synthetic data</Chip></div>
      {task.questions.map((question, index) => <div className="tile row between" key={`${index}-${question}`}><code>{question}</code><b>{task.answerKey[index]}</b></div>)}
      <small>The simulated Solver message contains questions only. Because all state resides in this browser, this is not a real security boundary.</small></Card>}
    {release}
  </Page>
}
