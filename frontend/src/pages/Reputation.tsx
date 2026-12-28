import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown } from 'lucide-react'
import { useStore } from '../store'
import { Card, Chip, Facts, Page, statusTone } from '../ui'

const y = (value: number) => 136 - Math.max(0, Math.min(1, value)) * 112

export default function Reputation() {
  const { agents, reputationEvents } = useStore()
  const skills = useMemo(
    () => [...new Set([...agents.map(agent => agent.skill), ...reputationEvents.map(event => event.skill)])],
    [agents, reputationEvents],
  )
  const [skill, setSkill] = useState('')
  const [agentId, setAgentId] = useState('')

  useEffect(() => {
    if (!skills.length) return
    if (!skill || !skills.includes(skill)) {
      const preferred = reputationEvents[0]?.skill ?? (skills.includes('algebra_solving') ? 'algebra_solving' : skills[0])
      setSkill(preferred)
    }
  }, [skills, skill, reputationEvents])

  const skillAgents = useMemo(() => {
    const bySkill = agents.filter(candidate =>
      candidate.skill === skill
      || Boolean(candidate.skillReputation?.[skill])
      || reputationEvents.some(e => e.skill === skill && e.agentId === candidate.id),
    )
    return bySkill.length ? bySkill : agents
  }, [agents, reputationEvents, skill])

  useEffect(() => {
    if (!skillAgents.length) return
    if (!agentId || !skillAgents.some(a => a.id === agentId)) {
      const withEvents = skillAgents.find(a => reputationEvents.some(e => e.skill === skill && e.agentId === a.id))
      setAgentId((withEvents ?? skillAgents[0]).id)
    }
  }, [skillAgents, agentId, reputationEvents, skill])

  const agent = skillAgents.find(candidate => candidate.id === agentId) ?? skillAgents[0]
  const records = useMemo(
    () => reputationEvents
      .filter(event => event.skill === skill && event.agentId === agent?.id)
      .sort((a, b) => b.time.localeCompare(a.time)),
    [reputationEvents, skill, agent?.id],
  )
  const chronological = [...records].reverse()
  const points = chronological.length
    ? [{ value: chronological[0].before }, ...chronological.map(event => ({ value: event.after }))]
    : []
  const line = points.map((point, index) => {
    const x = points.length < 2 ? 360 : 40 + index * (640 / (points.length - 1))
    return `${x},${y(point.value)}`
  }).join(' ')

  const skillStats = agent?.skillReputation?.[skill]
  const passCount = skillStats?.passes ?? records.filter(event => event.outcome === 'PASS').length
  const failCount = skillStats?.fails ?? records.filter(event => event.outcome === 'FAIL').length
  const currentScore = skillStats?.score ?? (agent?.skill === skill ? agent.score : Number(((passCount + 1) / (passCount + 2 * failCount + 2)).toFixed(3)))

  return <Page
    title="Reputation history"
    sub="Skill-scoped reputation computed solely from idempotently processed, Ed25519-signed verification receipts."
    actions={<div className="row">
      <label className="field">Skill
        <select value={skill} onChange={event => {
          const next = event.target.value
          setSkill(next)
          setAgentId('')
        }}>
          {skills.map(value => <option key={value}>{value}</option>)}
        </select>
      </label>
      <label className="field">Agent
        <select value={agent?.id ?? ''} onChange={event => setAgentId(event.target.value)}>
          {skillAgents.map(candidate => <option value={candidate.id} key={candidate.id}>{candidate.id}</option>)}
        </select>
      </label>
    </div>}
  >
    <div className="grid">
      <Card>
        <div className="row between top-align">
          <div>
            <small>Skill score · <code>{skill || '—'}</code></small>
            <div className="big tabular">{Number.isFinite(currentScore) ? currentScore.toFixed(3) : '—'}</div>
          </div>
          <Chip tone="line">Baseline 0.500</Chip>
        </div>
        <div className="row between">
          <span><b>{agent?.name ?? 'No matching agent'}</b> · <code>{agent?.id ?? '—'}</code></span>
          {agent && <small>{passCount} pass · {failCount} fail (total across skills: {agent.passes}P / {agent.fails}F)</small>}
        </div>
      </Card>

      <Card>
        <h2>Verified evidence summary</h2>
        <Facts className="four" items={[
          ['Passes', <span className="num goodtext">{passCount}</span>],
          ['Failures', <span className="num redtext">{failCount}</span>],
          ['Receipts', <span className="num">{records.length}</span>],
          ['Baseline', <span className="num">0.500</span>],
        ]} />
      </Card>
    </div>

    <Card>
      <div className="row between">
        <div>
          <h2>Score trajectory</h2>
          <small>History of recorded <code>{skill}</code> score transitions for {agent?.id ?? 'selected agent'}.</small>
        </div>
        <Chip>{points.length ? `${points.length} point(s)` : 'No transitions'}</Chip>
      </div>
      {points.length
        ? <svg viewBox="0 0 700 160" width="100%" role="img" aria-label={`${skill} reputation trajectory`}>
          {[0.1, 0.3, 0.5, 0.7, 0.9].map(value => <g key={value}>
            <line x1="40" x2="680" y1={y(value)} y2={y(value)} stroke="var(--line)" strokeDasharray={value > 0.1 ? '3 3' : undefined} />
            <text x="32" y={y(value) + 4} textAnchor="end" fontSize="11" fill="var(--muted)">{value.toFixed(1)}</text>
          </g>)}
          <polyline points={line} fill="none" stroke="var(--navy)" strokeWidth="2.5" />
          {points.map((point, index) => {
            const x = points.length < 2 ? 360 : 40 + index * (640 / (points.length - 1))
            return <circle key={`${index}-${point.value}`} cx={x} cy={y(point.value)} r="4" fill="var(--surface)" stroke="var(--navy)" strokeWidth="2" />
          })}
          <text x="40" y="156" fontSize="11" fill="var(--muted)">Earlier evidence</text>
          <text x="680" y="156" fontSize="11" textAnchor="end" fill="var(--muted)">Latest</text>
        </svg>
        : <p className="muted">No receipt-backed reputation updates recorded for this skill yet.</p>}
    </Card>

    <Card>
      <div className="row between">
        <div><h2>Receipt-backed reputation ledger</h2><small>Every entry links a task, Ed25519-signed receipt, outcome, and score transition.</small></div>
        <Chip>{records.length} event(s)</Chip>
      </div>
      {records.length
        ? <div className="table" tabIndex={0}><table>
          <thead><tr><th>Task</th><th>Receipt</th><th>Outcome</th><th>Score transition</th><th>Reason</th><th>Time (UTC)</th><th>Audit</th></tr></thead>
          <tbody>{records.map(event => <tr key={event.id} className={event.outcome === 'FAIL' ? 'flag' : ''}>
            <td><code>{event.taskId}</code></td>
            <td><code>{event.receiptId}</code></td>
            <td><Chip tone={statusTone(event.outcome)}>{event.outcome}</Chip></td>
            <td><code className="tabular">{event.before.toFixed(3)} → {event.after.toFixed(3)}</code></td>
            <td className="wrap">{event.reason}</td>
            <td><code className="tabular">{event.time.slice(0, 19).replace('T', ' ')}</code></td>
            <td>{event.auditEventId ? <Link className="link" to={`/audit?event=${encodeURIComponent(event.auditEventId)}`}>View</Link> : '—'}</td>
          </tr>)}</tbody>
        </table></div>
        : <p className="muted">Complete a verified task or run the Bad work security scenario to populate receipt evidence.</p>}
    </Card>

    <details className="disclosure">
      <summary><span>Scoring formula & manipulation safeguards</span><ChevronDown size={15} /></summary>
      <small>
        <code>R = (P + 1) / (P + 2F + 2)</code> weights verified failures twice as heavily as verified passes.
        Scores update solely from Ed25519-signed Auditor receipts deduplicated by MongoDB unique index (<code>source_receipt_id</code>).
        Public reviews, cancelled tasks, and local sandbox exercises never alter numeric reputation.
      </small>
    </details>
  </Page>
}
