import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { score } from '../data'
import { useStore } from '../store'
import { Card, Chip, Facts, Page } from '../ui'

const y = (value: number) => 140 - ((value - 0.3) / 0.7) * 112

export default function Reputation() {
  const { agents, reputationEvents } = useStore()
  const skills = [...new Set([...agents.map(agent => agent.skill), ...reputationEvents.map(event => event.skill)])]
  const [skill, setSkill] = useState('algebra_solving')
  const [agentId, setAgentId] = useState('SOLVER-001')
  const skillAgents = agents.filter(candidate => candidate.skill === skill)
  const agent = skillAgents.find(candidate => candidate.id === agentId) ?? skillAgents[0]
  const records = useMemo(() => reputationEvents.filter(event => event.skill === skill && event.agentId === agent?.id).sort((a, b) => b.time.localeCompare(a.time)), [reputationEvents, skill, agent?.id])
  const chronological = [...records].reverse()
  const points = chronological.length
    ? [{ value: chronological[0].before }, ...chronological.map(event => ({ value: event.after }))]
    : []
  const line = points.map((point, index) => {
    const x = points.length < 2 ? 360 : 40 + index * (640 / (points.length - 1))
    return `${x},${y(point.value)}`
  }).join(' ')
  const currentScore = agent ? score(agent.passes, agent.fails) : null
  const passCount = records.filter(event => event.outcome === 'PASS').length
  const failCount = records.filter(event => event.outcome === 'FAIL').length

  return <Page title="Reputation history">
    <div className="row between"><div><h2>Skill reputation</h2><p className="muted">Scores are scoped to one registered agent and skill.</p></div>
      <div className="row">
        <label className="field">Filter by skill<select value={skill} onChange={event => { setSkill(event.target.value); setAgentId(agents.find(candidate => candidate.skill === event.target.value)?.id ?? '') }}>{skills.map(value => <option key={value}>{value}</option>)}</select></label>
        <label className="field">Agent<select value={agent?.id ?? ''} onChange={event => setAgentId(event.target.value)}>{skillAgents.map(candidate => <option value={candidate.id} key={candidate.id}>{candidate.id}</option>)}</select></label>
      </div>
    </div>
    <div className="grid">
      <Card><div className="big">{currentScore?.toFixed(3) ?? '—'}</div><div className="muted">Current reputation · {agent?.name ?? 'No agent for this skill'}</div><code>{agent?.id ?? 'No matching agent'}</code>
        <div className="row"><Chip tone="line"><code>{skill}</code></Chip><span className="muted">Baseline 0.500</span></div>
        {agent && <small>Reputation is computed from {agent.passes} verified passes and {agent.fails} verified failures in the synthetic profile.</small>}</Card>
      <Card><h3>Session evidence</h3><small>Only reputation events produced in this browser session are shown.</small>
        <Facts className="four" items={[
          ['Recorded passes', <span className="num">{passCount}</span>],
          ['Recorded failures', <span className="num">{failCount}</span>],
          ['Events shown', <span className="num">{records.length}</span>],
          ['Profile baseline', <span className="num">0.500</span>],
        ]} /></Card>
    </div>
    <Card><h3>Score calculation and manipulation resistance</h3>
      <p className="muted">This transparent prototype heuristic is not a calibrated probability. Only eligible, independently verified task outcomes should update a production skill score.</p>
      <p><code>R=(P+1)/(P+2F+2)</code>, where P is verified passes and F is verified failures.</p>
      <p>Public reviews do not change numeric reputation. This local store de-duplicates score updates by task/agent/skill. A production system must enforce that key server-side, require a verification receipt, and exclude cancelled, canary, or infrastructure-inconclusive work.</p>
      <p><b>Limitations:</b> the browser simulation can be edited or reset; its events are not signed, immutable, or independently verified. Local de-duplication is illustrative, not tamper-proof; receipt IDs and score changes are not cryptographic proof.</p>
    </Card>
    <Card><h2>Score history</h2><div className="muted">Graph generated from {agent?.id ?? 'the selected agent'}'s recorded {skill} events.</div>
      {points.length
        ? <>
          <svg viewBox="0 0 700 160" width="100%" role="img" aria-label={`Synthetic ${skill} reputation history`}>
            {[0.3, 0.5, 0.7, 0.9].map(value => <g key={value}><line x1="40" x2="680" y1={y(value)} y2={y(value)} stroke="var(--line)" strokeDasharray={value > 0.3 ? '3 3' : undefined} /><text x="32" y={y(value) + 4} textAnchor="end" fontSize="11" fill="var(--muted)">{value.toFixed(1)}</text></g>)}
            <polyline points={line} fill="none" stroke="#2478c7" strokeWidth="2" />
            {points.map((point, index) => {
              const x = points.length < 2 ? 360 : 40 + index * (640 / (points.length - 1))
              return <circle key={`${index}-${point.value}`} cx={x} cy={y(point.value)} r="3.5" fill="var(--surface)" stroke="#2478c7" strokeWidth="2" />
            })}
            <text x="40" y="156" fontSize="11" fill="var(--muted)">Earlier evidence</text><text x="680" y="156" fontSize="11" textAnchor="end" fill="var(--muted)">Latest</text>
          </svg>
          <div className="grid">{records.slice(0, 2).map(event => <div className="tile" key={event.id}><b>{event.before.toFixed(3)} → {event.after.toFixed(3)}</b><small>{event.taskId} · {event.outcome} · {event.time}</small></div>)}</div>
        </>
        : <p className="muted">No reputation score events recorded for this skill.</p>}
    </Card>
    <div className="row between"><div><h2>Reputation updates and receipts</h2><small>Each row includes agent, skill, task, outcome, reason, and associated receipt ID.</small></div></div>
    {records.length
      ? <div className="grid">{records.map(event => {
        const owner = agents.find(candidate => candidate.id === event.agentId)?.owner
        return <Card key={event.id}>
          <div className="row between"><h3>{event.agentId}</h3><Chip tone={event.outcome === 'FAIL' ? 'bad' : 'info'}>Synthetic verified {event.outcome}</Chip></div>
          <Facts items={[
            ['Owner', owner ?? 'Unknown synthetic owner'],
            ['Skill evaluated', <code>{event.skill}</code>],
            ['Task ID', <code>{event.taskId}</code>],
            ['Score before / after', <code>{event.before.toFixed(3)} → {event.after.toFixed(3)}</code>],
            ['Outcome', event.outcome === 'PASS' ? 'Simulated verified success' : 'Simulated verified failure'],
            ['Reason for change', event.reason],
            ['Associated receipt', <code>{event.receiptId}</code>],
            ['Timestamp', <code>{event.time}</code>],
          ]} />
          <div className="row between"><small>Receipt reference only. The frontend does not verify its signature or enforce idempotency.</small>
            {event.auditEventId && <Link className="link" to={`/audit?event=${encodeURIComponent(event.auditEventId)}`}>Audit event</Link>}</div>
        </Card>
      })}</div>
      : <Card>No score updates for {skill}. Future local workflow or bad-work simulations may add synthetic entries.</Card>}
  </Page>
}
