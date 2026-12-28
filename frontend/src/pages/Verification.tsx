import { Link } from 'react-router-dom'
import { ChevronDown, KeyRound, ShieldCheck } from 'lucide-react'
import { useStore } from '../store'
import { statusLabel } from '../task'
import { Card, Chip, Facts, Page, statusTone } from '../ui'

export default function Verification() {
  const { task, taskReceipts, events, reputationEvents, agentMode, auditorKey, approve } = useStore()
  const audit = [...events].reverse().find(event => event.taskId === task.id && ['AUDIT_PASSED', 'AUDIT_FAILED'].includes(event.type))
  const started = events.some(event => event.taskId === task.id && event.type === 'AUDIT_STARTED')
  const passed = task.verification === 'PASS' && (!audit || audit.type === 'AUDIT_PASSED')
  const failed = task.verification === 'FAIL' && (!audit || audit.type === 'AUDIT_FAILED')
  const ready = task.status === 'AWAITING_APPROVAL' && passed
  const scoreEvents = reputationEvents.filter(event => event.taskId === task.id)
  const verdict = passed ? 'VERIFIED PASS' : failed ? 'VERIFIED FAIL' : 'NO VERDICT'
  const why = ready
    ? 'Independent SymPy verification passed and signed receipts were processed. Human approval releases final output.'
    : failed
      ? 'Verification failed. Approval cannot override a failed verification.'
      : task.status === 'CANCELLED'
        ? 'Cancelled tasks receive no quality verdict or reputation update.'
        : task.status === 'COMPLETED'
          ? 'Task output approved by operator and released.'
          : `Waiting for independent verification (current state: ${statusLabel(task)}).`

  return <Page
    title="Verification & signed receipts"
    mobileTitle="Verification"
    sub="Independent SymPy ground-truth checks, Ed25519-signed Auditor receipts, and human release approval."
    actions={<div className="row">
      <Link className="btn" to="/tasks">Return to collaboration</Link>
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
        ['Pinned Auditor key', <span className="row"><KeyRound size={13} /><code>{auditorKey?.key_id ?? 'Not pinned'}</code></span>],
        ['Runtime', agentMode === 'groq' ? 'Backend Groq + SymPy' : 'Mock + SymPy'],
      ]} />
    </Card>

    <Card>
      <div className="row between">
        <div>
          <h2>Per-item SymPy verification</h2>
          <small>Auditor independently solves each equation from question text without trusting agent claims.</small>
        </div>
        <Chip tone={task.questions.length ? 'info' : 'soft'}>{task.questions.length} item(s)</Chip>
      </div>

      {task.verificationRecomputed && <div className="note-banner info-box">
        <small>Per-item details were recomputed with the current verifier for this historical task; original signed receipts remain unaltered.</small>
      </div>}

      {task.questions.length
        ? <div className="table" tabIndex={0}><table>
          <thead><tr><th>#</th><th>Equation</th><th>SymPy expected</th><th>Solver submitted</th><th>Writer key</th><th>Writer check</th><th>Solver check</th></tr></thead>
          <tbody>{task.questions.map((question, index) => {
            const r = task.verificationResults?.[index]
            const status = r?.status ?? 'PENDING'
            const writerStatus = r?.writerStatus ?? (task.answerKey[index] ? 'PASS' : 'PENDING')
            return <tr key={`${index}-${question}`} className={status === 'FAIL' || writerStatus === 'FAIL' ? 'flag' : ''}>
              <td className="tabular">{index + 1}</td>
              <td><code>{question}</code></td>
              <td><code>{r?.recomputed || '—'}</code></td>
              <td><code>{r?.submitted ?? task.solverAnswers[index] ?? '—'}</code></td>
              <td><code>{r?.answerKey ?? task.answerKey[index] ?? 'Restricted'}</code></td>
              <td>
                <Chip tone={statusTone(writerStatus)}>{writerStatus}</Chip>
                {r?.writerReason && <small className="redtext">{r.writerReason}</small>}
              </td>
              <td>
                <Chip tone={statusTone(status)}>{status}</Chip>
                {r?.reason && <small className="redtext">{r.reason}</small>}
              </td>
            </tr>
          })}</tbody>
        </table></div>
        : <p className="muted">Items appear once the Writer stage completes.</p>}
    </Card>

    <Card>
      <div className="row between">
        <div>
          <h2>Ed25519-signed verification receipts</h2>
          <small>Cryptographically signed by pinned Auditor key and deduplicated by unique <code>source_receipt_id</code>.</small>
        </div>
        <Chip>{taskReceipts.length} receipt(s)</Chip>
      </div>
      {taskReceipts.length
        ? <div className="grid">{taskReceipts.map(receipt => <div className={`tile ${receipt.outcome === 'FAIL' ? 'bad-box' : ''}`} key={receipt.receipt_id}>
          <div className="row between">
            <b>{receipt.agent_id} · <code>{receipt.skill}</code></b>
            <div className="row">
              <Chip tone={statusTone(receipt.outcome)}>{receipt.outcome}</Chip>
              <Chip tone={receipt.status === 'PROCESSED' ? 'good' : 'warn'}>{receipt.status}</Chip>
            </div>
          </div>
          <Facts className="one" items={[
            ['Receipt ID', <code>{receipt.receipt_id}</code>],
            ['Auditor key ID', <code>{receipt.auditor_key_id}</code>],
            ['Evidence hash', <code>{receipt.evidence_hash}</code>],
            ['Ed25519 signature', <code>{receipt.signature.slice(0, 40)}…</code>],
            ['Checks', <code>schema={String(receipt.checks.schema_valid)} · math={String(receipt.checks.independent_solution_valid)}</code>],
            ['Issued (UTC)', <code className="tabular">{receipt.issued_at}</code>],
          ]} />
        </div>)}</div>
        : <p className="muted">Signed receipts are generated when the task completes SymPy verification.</p>}
    </Card>

    <div className="grid">
      <Card>
        <div className="row between"><h2>Reputation attribution</h2><Link className="link" to="/reputation">Reputation ledger</Link></div>
        {scoreEvents.length
          ? <div className="stack">{scoreEvents.map(event => <div className="tile" key={event.id}>
            <div className="row between"><b>{event.agentId}</b><Chip tone={statusTone(event.outcome)}>{event.outcome} · {event.skill}</Chip></div>
            <Facts items={[
              ['Score change', <code className="tabular">{event.before.toFixed(3)} → {event.after.toFixed(3)}</code>],
              ['Receipt', <code>{event.receiptId}</code>],
            ]} />
            <small>{event.reason}</small>
          </div>)}</div>
          : <p className="muted">No reputation updates recorded for this task yet.</p>}
      </Card>

      <Card>
        <div className="row between"><h2>Human release gate</h2><Chip tone={task.status === 'COMPLETED' ? 'good' : ready ? 'warn' : 'soft'}>{task.status === 'COMPLETED' ? 'Released' : ready ? 'Awaiting operator' : 'Locked'}</Chip></div>
        {task.status === 'COMPLETED'
          ? <ul className="lines">{task.questions.map((question, index) => <li className="row between" key={`${index}-${question}`}>
            <code>{question}</code><b><code>{task.answerKey[index]}</code></b>
          </li>)}</ul>
          : <p className="muted">Automated SymPy verification (<code>AWAITING_APPROVAL</code>) is separate from human release approval (<code>COMPLETED</code>). Approve above to release the verified solution set.</p>}
      </Card>
    </div>

    <details className="disclosure">
      <summary><span>Verification boundary, role isolation & Ed25519 key</span><ChevronDown size={15} /></summary>
      <small>
        Planner, Writer, and Solver are backend-managed prototype roles ({agentMode} mode); Solver receives questions only without the Writer&apos;s reference answer key.
        The Auditor independently solves supported integer-coefficient degree-1 and degree-2 equations in <code>x</code> via SymPy and signs receipts with Ed25519.
        {auditorKey ? ` Pinned public key: ${auditorKey.public_key}` : ''}
      </small>
    </details>
  </Page>
}
