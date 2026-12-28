import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, Lock, Play, ShieldAlert, ShieldCheck, TriangleAlert } from 'lucide-react'
import { useStore } from '../store'
import { type AttackName, type AttackReport } from '../data'
import { Card, Chip, Facts, Modal, Page, statusTone } from '../ui'

const DEMOS: {
  name: AttackName
  summary: string
  attacker: string
  target: string
  attempted: string
  execution: string
  acceptedVsRejected: string
  limitation: string
}[] = [
  {
    name: 'Impersonation',
    summary: 'Forged Ed25519 agent signature',
    attacker: 'ATTACKER-TEST-01 (untrusted key)',
    target: 'WRITER-001',
    attempted: 'Build and sign a broker message envelope claiming WRITER-001 identity with an unrelated Ed25519 private key.',
    execution: 'Backend validates the signed envelope against WRITER-001’s registered Ed25519 public key.',
    acceptedVsRejected: 'Blocked (INVALID_SIGNATURE): envelope rejected; nothing routed; score unchanged.',
    limitation: 'Exercises signature rejection with synthetic keys; not a live external penetration test.',
  },
  {
    name: 'Fake reviews',
    summary: 'Unverified / receipt-less review submission',
    attacker: 'REVIEWER-SYNTH-01 (unregistered)',
    target: 'WRITER-001',
    attempted: 'Submit a positive review with no verified task participation or processed receipt link.',
    execution: 'Backend runs full review eligibility (registration, active key, participation, owner separation, completed task, processed receipt).',
    acceptedVsRejected: 'Blocked (REVIEW_NOT_ELIGIBLE / FAKE_REVIEW_REJECTED): rejected as review & reputation evidence; only the rejection audit record is logged.',
    limitation: 'Blocks unregistered, self, same-owner, and unverified reviews; collusion across separate fabricated owner accounts requires external identity proofing.',
  },
  {
    name: 'Bad work',
    summary: 'Incorrect math answer detection',
    attacker: 'SOLVER-001 (synthetic scenario)',
    target: 'SOLVER-001',
    attempted: 'Submit x=6 for 2*x + 3 = 11 and claim success.',
    execution: 'SymPy independently computes x=4, rejects x=6, signs an Auditor failure receipt, and scores it once.',
    acceptedVsRejected: 'Detected (VERIFICATION_FAILED): failure receipt issued and SOLVER-001 failure count updates once without affecting active collaborations.',
    limitation: 'Exercises the backend SymPy verifier on a fixed vector; does not demonstrate containment of an external agent runtime.',
  },
]

function Report({ report }: { report: AttackReport }) {
  const boxTone = report.outcome === 'DETECTED' || report.outcome === 'FAILED'
    ? 'bad-box'
    : report.outcome === 'PARTIALLY_MITIGATED'
      ? 'warn-box'
      : 'info-box'

  return <div className={`tile ${boxTone}`}>
    <div className="row between">
      <b>Latest backend outcome</b>
      <Chip tone={statusTone(report.outcome)}>{report.outcome.replaceAll('_', ' ')}</Chip>
    </div>
    <Facts className="one" items={[
      ['What bad agent tried', report.attempted],
      ['Network response', `${report.reasonCode} — ${report.response}`],
      ['Reputation impact', `${report.reputationImpact} (${report.scoreBefore.toFixed(3)} → ${report.scoreAfter.toFixed(3)})`],
      ['Receipt', report.receiptId ? <code>{report.receiptId}</code> : 'None issued'],
      ['Audit event', <Link className="link" to={`/audit?event=${encodeURIComponent(report.auditEventId)}`}>{report.auditEventId}</Link>],
    ]} />
  </div>
}

export default function Security() {
  const { attackReports, runAttack, sessionRoleLabel } = useStore()
  const [pending, setPending] = useState<AttackName | null>(null)
  const [running, setRunning] = useState(false)
  const [runError, setRunError] = useState('')

  const latest = (name: AttackName) => attackReports.find(report => report.name === name)
  const blocked = attackReports.filter(report => report.outcome === 'BLOCKED').length
  const partial = attackReports.filter(report => report.outcome === 'PARTIALLY_MITIGATED').length
  const detected = attackReports.filter(report => report.outcome === 'DETECTED').length

  return <Page
    title="Security center"
    sub="Executable backend simulations for Impersonation, Fake reviews, and Bad work with persisted audit outcomes."
  >
    <div className="note-banner warn-box">
      <div className="row">
        <ShieldCheck size={17} />
        <span><b>Prototype simulation boundary:</b> Opt-in scenarios invoke real backend validators on synthetic records; they are not proof of production security or external-agent isolation.</span>
      </div>
      <Chip tone="good">{sessionRoleLabel || 'Demo User + Admin'} · Authorized</Chip>
    </div>

    <div className="grid four" style={{ '--n': 4 } as React.CSSProperties}>
      <Card><div className="row"><ShieldCheck size={16} className="muted" /><small>Total runs</small></div><div className="num">{attackReports.length}</div></Card>
      <Card><div className="row"><Lock size={16} className="muted" /><small>Blocked</small></div><div className="num">{blocked}</div></Card>
      <Card><div className="row"><ShieldAlert size={16} className="muted" /><small>Partially mitigated</small></div><div className="num">{partial}</div></Card>
      <Card><div className="row"><TriangleAlert size={16} className="redtext" /><small>Bad work detected</small></div><div className="num redtext">{detected}</div></Card>
    </div>

    <div className="grid" style={{ '--n': 3 } as React.CSSProperties}>
      {DEMOS.map(demo => {
        const report = latest(demo.name)
        return <Card key={demo.name}>
          <div>
            <h2>{demo.name}</h2>
            <small>{demo.summary}</small>
          </div>

          <Facts className="one" items={[
            ['Attempted attack', demo.attempted],
            ['Enforcement', demo.acceptedVsRejected],
          ]} />

          {report
            ? <Report report={report} />
            : <div className="tile"><small>Not run yet in this session.</small></div>}

          <details className="disclosure">
            <summary><span>Inputs & limitation</span><ChevronDown size={14} /></summary>
            <small><b>Actor:</b> {demo.attacker} → {demo.target}</small>
            <small><b>Check:</b> {demo.execution}</small>
            <small><b>Limitation:</b> {demo.limitation}</small>
          </details>

          <button className="btn primary wide" disabled={running} onClick={() => { setRunError(''); setPending(demo.name) }}>
            <Play size={14} />Run {demo.name.toLowerCase()}
          </button>
        </Card>
      })}
    </div>

    <Card>
      <div className="row between">
        <div><h2>Security scenario history</h2><small>Persisted backend outcomes across runs, linked to audit events.</small></div>
        <Link className="link" to="/audit">Open full audit log</Link>
      </div>
      {attackReports.length
        ? <div className="table" tabIndex={0}><table>
          <thead><tr><th>Scenario</th><th>Outcome</th><th>Reason</th><th>Reputation impact</th><th>Audit event</th><th>Time (UTC)</th></tr></thead>
          <tbody>{attackReports.map(report => <tr key={report.id} className={report.outcome === 'DETECTED' ? 'flag' : ''}>
            <td><b>{report.name}</b><small>{report.attacker} → {report.target}</small></td>
            <td><Chip tone={statusTone(report.outcome)}>{report.outcome.replaceAll('_', ' ')}</Chip></td>
            <td><code>{report.reasonCode}</code></td>
            <td className="wrap">{report.reputationImpact}</td>
            <td><Link className="link" to={`/audit?event=${encodeURIComponent(report.auditEventId)}`}><code>{report.auditEventId.slice(0, 18)}…</code></Link></td>
            <td><code className="tabular">{report.time.slice(11, 19)}</code></td>
          </tr>)}</tbody>
        </table></div>
        : <p className="muted">No security runs recorded yet. Trigger a scenario above to test backend enforcement.</p>}
    </Card>

    {pending && <Modal title={`Run ${pending.toLowerCase()} scenario?`} preventClose={running} onClose={() => { if (!running) setPending(null) }}>
      <p>Calls <code>POST /api/v1/attacks/…/run</code> using your demo-admin bearer token and persists the outcome in the backend audit log.</p>
      {runError && <div className="tile bad-box" role="alert"><small className="redtext">{runError}</small></div>}
      <div className="row between">
        <button className="btn" disabled={running} onClick={() => setPending(null)}>Close</button>
        <button className="btn primary" disabled={running} onClick={async () => {
          if (running) return
          setRunning(true)
          setRunError('')
          try {
            await runAttack(pending)
            setPending(null)
          } catch (error) {
            setRunError(error instanceof Error ? error.message : 'The backend scenario failed.')
          } finally {
            setRunning(false)
          }
        }}>{running ? 'Running…' : 'Run scenario'}</button>
      </div>
    </Modal>}
  </Page>
}
