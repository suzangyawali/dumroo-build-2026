import { Link } from 'react-router-dom'
import { ChevronDown, KeyRound, ShieldCheck } from 'lucide-react'
import { useStore } from '../store'
import { statusLabel } from '../task'
import { Card, Chip, Facts, Page, statusTone } from '../ui'

export default function Verification() {
  const { task, events, reputationEvents, agentMode, auditorKey, approve } = useStore()
  const audit = [...events].reverse().find(event => event.taskId === task.id && ['AUDIT_PASSED', 'AUDIT_FAILED'].includes(event.type))
  const started = events.some(event => event.taskId === task.id && event.type === 'AUDIT_STARTED')
  const passed = task.verification === 'PASS' && (!audit || audit.type === 'AUDIT_PASSED')
  const failed = task.verification === 'FAIL' && (!audit || audit.type === 'AUDIT_FAILED')
  const ready = task.status === 'AWAITING_APPROVAL' && passed
  const scoreEvents = reputationEvents.filter(event => event.taskId === task.id)
  const verdict = passed ? 'VERIFIED PASS' : failed ? 'VERIFIED FAIL' : 'NO VERDICT'
  const why = ready
    ? 'Independent SymPy verification passed. Teacher approval releases this worksheet.'
    : failed
      ? 'Verification failed. Approval cannot override a failure.'
      : task.status === 'CANCELLED'
        ? 'Cancelled tasks receive no verdict or reputation update.'
        : task.status === 'COMPLETED'
          ? 'Worksheet approved and answer key released.'
          : `Waiting for verification (current state: ${statusLabel(task)}).`

  return <Page
    title="Auditor and Verification"
    sub="Independent SymPy verification, pinned Ed25519 receipt signing, and teacher release approval."
    actions={<div className="row">
      <Link className="btn" to="/tasks">Return to task</Link>
      <button className="btn primary" disabled={!ready} onClick={approve}><ShieldCheck size={15} />Approve release</button>
    </div>}
  >
    <Card className={passed ? 'good-box' : failed ? 'bad-box' : ''}>
      <div className="row between top-align">
        <div>
          <small>Selected task · <code>{task.id}</code></small>
          <h2>{task.title}</h2>
        </div>
        <div className="row">
          <Chip tone={statusTone(statusLabel(task))}>{statusLabel(task)}</Chip>
          <Chip tone={statusTone(verdict)}>{verdict}</Chip>
        </div>
      </div>

      <p className="muted">{why}</p>

      <Facts className="four" items={[
        ['Verdict', <span className={passed ? 'goodtext' : failed ? 'redtext' : ''}><b>{task.verification ?? 'PENDING'}</b></span>],
        ['Reason code', <code>{audit?.reason ?? (started ? 'IN_PROGRESS' : 'NOT_RUN')}</code>],
        ['Auditor key ID', <span className="row"><KeyRound size={13} /><code>{auditorKey?.key_id ?? 'Not pinned'}</code></span>],
        ['Runtime', agentMode === 'groq' ? 'Backend Groq + SymPy' : 'Mock + SymPy'],
      ]} />
    </Card>

    <Card>
      <div className="row between">
        <div>
          <h2>Question-by-question mathematical audit</h2>
          <small>SymPy recomputes every equation independently from the submitted question text.</small>
        </div>
        <Chip tone={task.questions.length ? 'info' : 'soft'}>{task.questions.length} question(s)</Chip>
      </div>

      {task.verificationRecomputed && <div className="note-banner info-box">
        <small>Per-question results were recalculated with the current verifier for this historical task; signed receipts remain unchanged.</small>
      </div>}

      {task.questions.length
        ? <div className="table" tabIndex={0}><table>
          <thead><tr><th>#</th><th>Equation</th><th>SymPy expected</th><th>Solver submitted</th><th>Writer key</th><th>Result</th></tr></thead>
          <tbody>{task.questions.map((question, index) => {
            const r = task.verificationResults?.[index]
            const status = r?.status ?? 'PENDING'
            return <tr key={`${index}-${question}`} className={status === 'FAIL' ? 'flag' : ''}>
              <td className="tabular">{index + 1}</td>
              <td><code>{question}</code></td>
              <td><code>{r?.recomputed || '—'}</code></td>
              <td><code>{r?.submitted ?? task.solverAnswers[index] ?? '—'}</code></td>
              <td><code>{r?.answerKey ?? task.answerKey[index] ?? 'Restricted'}</code></td>
              <td>
                <Chip tone={statusTone(status)}>{status}</Chip>
                {r?.reason && <small className="redtext">{r.reason}</small>}
              </td>
            </tr>
          })}</tbody>
        </table></div>
        : <p className="muted">Questions appear once the Writer stage completes.</p>}
    </Card>

    <div className="grid">
      <Card>
        <div className="row between"><h2>Reputation attribution</h2><Link className="link" to="/reputation">Reputation history</Link></div>
        {scoreEvents.length
          ? <div className="stack">{scoreEvents.map(event => <div className="tile" key={event.id}>
            <div className="row between"><b>{event.agentId}</b><Chip tone={statusTone(event.outcome)}>{event.outcome} · {event.skill}</Chip></div>
            <Facts items={[
              ['Score change', <code className="tabular">{event.before.toFixed(3)} → {event.after.toFixed(3)}</code>],
              ['Receipt', <code>{event.receiptId}</code>],
            ]} />
            <small>{event.reason}</small>
          </div>)}</div>
          : <p className="muted">No reputation events recorded for this task yet.</p>}
      </Card>

      <Card>
        <div className="row between"><h2>Released answer key</h2><Chip tone={task.status === 'COMPLETED' ? 'good' : 'soft'}>{task.status === 'COMPLETED' ? 'Released' : 'Teacher view'}</Chip></div>
        {task.answerKey.length
          ? <ul className="lines">{task.questions.map((question, index) => <li className="row between" key={`${index}-${question}`}>
            <code>{question}</code><b><code>{task.answerKey[index]}</code></b>
          </li>)}</ul>
          : <p className="muted">Answer key remains Auditor-only until verification completes.</p>}
      </Card>
    </div>

    <details className="disclosure">
      <summary><span>Verification boundary & pinned key details</span><ChevronDown size={15} /></summary>
      <small>Supported scope: integer-coefficient degree-1 and degree-2 equations in <code>x</code>. {auditorKey ? `Pinned public key: ${auditorKey.public_key}` : ''}</small>
    </details>
  </Page>
}
