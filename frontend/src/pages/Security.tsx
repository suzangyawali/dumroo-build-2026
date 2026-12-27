import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Lock, Play, ShieldCheck, TriangleAlert } from 'lucide-react'
import { useStore } from '../store'
import { type AttackName, type AttackReport } from '../data'
import { Card, Chip, Facts, Modal, Page } from '../ui'

const DEMOS: { name: AttackName; attacker: string; target: string; attempted: string; execution: string; response: string; limitation: string }[] = [
  {
    name: 'Impersonation', attacker: 'ATTACKER-TEST-01 · synthetic test account', target: 'WRITER-001',
    attempted: 'Copy the WRITER-001 public profile and sign a task message with a different key.',
    execution: 'Backend signs a synthetic message with a separate Ed25519 test key and verifies it against the registered public key.',
    response: 'INVALID_SIGNATURE · do not route a task action · score unchanged.',
    limitation: 'This exercises signature rejection with synthetic keys; it is not a production penetration test.',
  },
  {
    name: 'Fake reviews', attacker: 'REVIEWER-SYNTH-01 · unregistered synthetic account', target: 'WRITER-001',
    attempted: 'Submit a positive review without a verified task receipt or participation record.',
    execution: 'Backend runs full review validation (registration, participation, owner separation, and receipt checks) and logs FAKE_REVIEW_REJECTED.',
    response: 'BLOCKED · REVIEW_NOT_ELIGIBLE · reviews never change numeric reputation.',
    limitation: 'Review validation blocks unverified, self, and same-owner reviews; collusion across separate real accounts requires external identity proofing.',
  },
  {
    name: 'Bad work', attacker: 'SOLVER-001 · synthetic local agent', target: 'SOLVER-001',
    attempted: 'Submit x=6 for 2*x + 3 = 11 and claim it is correct.',
    execution: 'Backend checks the fixed sample with the restricted equation parser and SymPy.',
    response: 'VERIFICATION_FAILED · signed Solver skill-failure receipt is processed.',
    limitation: 'A fixed test vector exercises the backend verifier; it does not demonstrate containment of a live external agent.',
  },
]

function Report({ report }: { report: AttackReport }) {
  const tone = report.outcome === 'DETECTED' || report.outcome === 'FAILED' ? 'bad' : 'info'
  return <div className="tile">
    <div className="row between"><b>Latest run · {report.time}</b><Chip tone={tone}>{report.outcome.replaceAll('_', ' ')}</Chip></div>
    <Facts className="one" items={[
      ['Attacker identity', report.attacker], ['Target agent', report.target || 'Not applicable'],
      ['Task / scenario', <code>{report.taskId}</code>], ['Attack attempted', report.attempted],
      ['Execution details', report.execution], ['System response', report.response],
      ['Reason code', <code>{report.reasonCode}</code>], ['Reputation impact', report.reputationImpact],
      ['Score before / after', `${report.scoreBefore.toFixed(3)} → ${report.scoreAfter.toFixed(3)}`],
      ['Receipt', report.receiptId ? <code>{report.receiptId}</code> : 'No receipt issued'],
      ['Evidence / audit event', <Link className="link" to={`/audit?event=${encodeURIComponent(report.auditEventId)}`}>{report.auditEventId}</Link>],
      ['Known limitation', report.limitation],
    ]} />
  </div>
}

export default function Security() {
  const { attackReports, runAttack } = useStore()
  const [pending, setPending] = useState<AttackName | null>(null)
  const [running, setRunning] = useState(false)
  const [runError, setRunError] = useState('')
  const latest = (name: AttackName) => attackReports.find(report => report.name === name)
  const blocked = attackReports.filter(report => report.outcome === 'BLOCKED').length
  const partial = attackReports.filter(report => report.outcome === 'PARTIALLY_MITIGATED').length
  const detected = attackReports.filter(report => report.outcome === 'DETECTED').length

  return <Page title="Security center">
    <Card className="bad-box">
      <h2 className="row"><ShieldCheck size={18} />Controlled backend demonstration environment</h2>
      <p>Controls call the backend and use synthetic accounts and made-up task data. No real people are contacted, no payments or public posts are made, and private/API keys are not displayed.</p>
      <p><b>Important:</b> These synthetic backend scenarios are not evidence of production security or independent external-agent execution. Each run is opt-in and its backend outcome is persisted.</p>
    </Card>
    <h2>Recorded outcomes</h2>
    <p className="muted">Runs are read from persisted backend audit events. The outcome and limitations are reported for each execution.</p>
    <div className="grid">
      <Card><div className="row"><ShieldCheck /><div><div className="num">{attackReports.length}</div><small>Backend scenarios run</small></div></div></Card>
      <Card><div className="row"><Lock /><div><div className="num">{blocked + partial}</div><small>Blocked or partially mitigated</small></div></div></Card>
      <Card><div className="row"><TriangleAlert /><div><div className="num">{detected}</div><small>Incorrect work detected</small></div></div></Card>
    </div>
    <h2>Independent attack controls</h2>
    <p className="muted">Open a scenario to inspect its synthetic test inputs, run it independently, and inspect the resulting report and audit event.</p>
    <div className="grid">{DEMOS.map(demo => {
      const report = latest(demo.name)
      return <Card key={demo.name}>
        <div><h2>{demo.name}</h2><p className="muted">Backend synthetic security scenario</p></div>
        <Facts className="one" items={[
          ['Attacker identity', demo.attacker], ['Target agent', demo.target],
          ['Attack attempted', demo.attempted], ['Execution details', demo.execution],
          ['Expected backend response', demo.response],
          ['Reputation impact', demo.name === 'Bad work' ? 'A signed failure receipt changes the Solver skill score; see the report after running.' : 'No numeric score change for this scenario.'],
          ['Limitation', demo.limitation],
        ]} />
        {report ? <Report report={report} /> : <p className="muted">No result yet. This test has not run in this session.</p>}
        <button className="btn primary wide" disabled={running} onClick={() => { setRunError(''); setPending(demo.name) }}><Play size={15} />Run {demo.name.toLowerCase()} scenario</button>
      </Card>
    })}</div>
    <Card>
      <h2>Security event history</h2>
      <p className="muted">Run-specific backend records only; no prefilled attack is presented as an executed defense.</p>
      {attackReports.length
        ? <div className="table" tabIndex={0}><table><thead><tr>{['Time', 'Attack', 'Attacker', 'Target', 'Outcome', 'Reason', 'Reputation', 'Audit event'].map(label => <th key={label}>{label}</th>)}</tr></thead>
          <tbody>{attackReports.map(report => <tr key={report.id}>
            <td><code>{report.time}</code></td><td>{report.name}</td><td>{report.attacker}</td><td>{report.target}</td>
            <td><Chip tone={report.outcome === 'DETECTED' || report.outcome === 'FAILED' ? 'bad' : 'info'}>{report.outcome}</Chip></td>
            <td><code>{report.reasonCode}</code></td><td>{report.reputationImpact}</td>
            <td><Link className="link" to={`/audit?event=${encodeURIComponent(report.auditEventId)}`}>{report.auditEventId}</Link></td>
          </tr>)}</tbody></table></div>
        : <p className="muted">No security audit events yet. Run one of the three independent scenarios above.</p>}
    </Card>
    {pending && <Modal title={`Run ${pending.toLowerCase()} backend scenario?`} preventClose={running} onClose={() => { if (!running) setPending(null) }}>
      <p>This calls the backend synthetic test and writes its outcome to the audit history. It does not contact an external agent. The separate demo-admin token is required.</p>
      {runError && <p className="redtext" role="alert">{runError}</p>}
      <div className="row between"><button className="btn" disabled={running} onClick={() => setPending(null)}>Close</button>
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
        }}>{running ? 'Running…' : 'Run backend scenario'}</button></div>
    </Modal>}
  </Page>
}
