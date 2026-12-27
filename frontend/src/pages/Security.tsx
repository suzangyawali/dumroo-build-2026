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
    execution: 'Compare the synthetic test signer identity with the registered public-key ID. No real signature or task message is submitted.',
    response: 'Expected local scenario: INVALID_SIGNATURE · do not route a task action · score unchanged.',
    limitation: 'The browser does not verify Ed25519 signatures or enforce a real broker decision.',
  },
  {
    name: 'Fake reviews', attacker: 'REVIEWER-SYNTH-01 and REVIEWER-SYNTH-02 · shared synthetic owner', target: 'WRITER-001',
    attempted: 'Submit positive reviews without completed-task receipt links from same-owner test accounts.',
    execution: 'Check the synthetic records for receipt linkage and owner separation. No review API is called.',
    response: 'Expected local scenario: REVIEW_NOT_ELIGIBLE · reviews do not change numeric reputation.',
    limitation: 'Same-owner filtering does not stop collusion among fabricated independent owner accounts; that case is not tested.',
  },
  {
    name: 'Bad work', attacker: 'SOLVER-001 · synthetic local agent', target: 'SOLVER-001',
    attempted: 'Submit x=6 for 2*x + 3 = 11 and claim it is correct.',
    execution: 'Compare the fixed sample answer with its displayed sample ground truth, x=4.',
    response: 'Expected local scenario: VERIFICATION_FAILED · simulated Solver skill-failure receipt.',
    limitation: 'This is a fixed browser-side sample comparison, not a Pydantic/SymPy audit or signed receipt.',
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
  const latest = (name: AttackName) => attackReports.find(report => report.name === name)
  const blocked = attackReports.filter(report => report.outcome === 'BLOCKED').length
  const partial = attackReports.filter(report => report.outcome === 'PARTIALLY_MITIGATED').length
  const detected = attackReports.filter(report => report.outcome === 'DETECTED').length

  return <Page title="Security center">
    <Card className="bad-box">
      <h2 className="row"><ShieldCheck size={18} />Controlled local demonstration environment</h2>
      <p>All controls below run deterministic browser-only scenarios against synthetic accounts and made-up task data. No real people are contacted, no payments or public posts are made, and no private/API keys are displayed or used.</p>
      <p><b>Important:</b> outcomes are local simulations, not evidence of live security enforcement. Each attack is opt-in and independently executed.</p>
    </Card>
    <h2>Session outcomes</h2>
    <p className="muted">Only runs performed in this browser session are counted. The outcome and any limitation are reported per run.</p>
    <div className="grid">
      <Card><div className="row"><ShieldCheck /><div><div className="num">{attackReports.length}</div><small>Local scenarios run</small></div></div></Card>
      <Card><div className="row"><Lock /><div><div className="num">{blocked + partial}</div><small>Blocked or partially mitigated</small></div></div></Card>
      <Card><div className="row"><TriangleAlert /><div><div className="num">{detected}</div><small>Incorrect work detected</small></div></div></Card>
    </div>
    <h2>Independent attack controls</h2>
    <p className="muted">Open a scenario to inspect its local test inputs, run it independently, and inspect the resulting report and audit event.</p>
    <div className="grid">{DEMOS.map(demo => {
      const report = latest(demo.name)
      return <Card key={demo.name}>
        <div><h2>{demo.name}</h2><p className="muted">Synthetic attack scenario</p></div>
        <Facts className="one" items={[
          ['Attacker identity', demo.attacker], ['Target agent', demo.target],
          ['Attack attempted', demo.attempted], ['Execution details', demo.execution],
          ['Expected local response', demo.response],
          ['Reputation impact', demo.name === 'Bad work' ? 'A simulated failure receipt changes the Solver skill score; see the report after running.' : 'No numeric score change for this scenario.'],
          ['Limitation', demo.limitation],
        ]} />
        {report ? <Report report={report} /> : <p className="muted">No result yet. This test has not run in this session.</p>}
        <button className="btn primary wide" onClick={() => setPending(demo.name)}><Play size={15} />Run {demo.name.toLowerCase()} simulation</button>
      </Card>
    })}</div>
    <Card>
      <h2>Security event history</h2>
      <p className="muted">Run-specific synthetic records only; no prefilled attack is presented as an executed defense.</p>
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
    {pending && <Modal title={`Run ${pending.toLowerCase()} simulation?`} onClose={() => setPending(null)}>
      <p>This action changes only local demo state. It does not call an API, contact an agent, or enforce security on a real task.</p>
      <div className="row between"><button className="btn" onClick={() => setPending(null)}>Close</button>
        <button className="btn primary" onClick={() => { runAttack(pending); setPending(null) }}>Run local simulation</button></div>
    </Modal>}
  </Page>
}
