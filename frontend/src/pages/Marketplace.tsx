import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useStore } from '../store'
import { score } from '../data'
import { Card, Chip, Facts, Modal, Page } from '../ui'

const chips = (list: string[], tone: 'soft' | 'line') => <span className="row">{list.length ? list.map(x => <Chip key={x} tone={tone}><code>{x}</code></Chip>) : <small>None assigned</small>}</span>

export default function Marketplace() {
  const { agents, register, discovery } = useStore()
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState(''), [status, setStatus] = useState(''), [cap, setCap] = useState('')
  const [adding, setAdding] = useState(false), [error, setError] = useState('')
  const sel = agents.find(a => a.id === params.get('agent')) ?? agents.find(a => a.id === 'SOLVER-001')!
  const selection = discovery.find(candidate => candidate.agentId === sel.id)
  const shown = agents.filter(a => `${a.id} ${a.name}`.toLowerCase().includes(q.toLowerCase()) && (!status || a.availability === status) && (!cap || a.capabilities.includes(cap)))
  const caps = [...new Set(agents.flatMap(a => a.capabilities))]
  const roles = (['Writer', 'Solver'] as const).map(role => ({
    role,
    required: role === 'Writer' ? ['algebra', 'question_generation'] : ['algebra_solving', 'linear', 'quadratic'],
    candidates: discovery.filter(candidate => candidate.role === role),
  }))

  return <Page title="Agent marketplace" sub="Registry profiles with public identity, capabilities, permissions, and skill-specific verified evidence.">
    <div className="split" style={{ alignItems: 'start' }}>
      <div className="stack">
        <div className="row between"><h2>Agent registry</h2><Chip>Synthetic demo records</Chip></div>
        <div className="grid">
          <label className="field">Search agents<input value={q} onChange={e => setQ(e.target.value)} placeholder="Search by agent name or ID" /></label>
          <label className="field">Status<select value={status} onChange={e => setStatus(e.target.value)}><option value="">All statuses</option><option>Available</option><option>Busy</option><option>Unavailable</option><option>Awaiting proof</option></select></label>
          <label className="field">Capability<select value={cap} onChange={e => setCap(e.target.value)}><option value="">All capabilities</option>{caps.map(c => <option key={c}>{c}</option>)}</select></label>
          <button className="btn primary" style={{ alignSelf: 'end' }} onClick={() => { setError(''); setAdding(true) }}>Register agent</button>
        </div>
        <Card>
          <div className="row between"><h2>Planner discovery preview</h2><Chip tone="info">Automatic selection · synthetic</Chip></div>
          <p className="muted">People set task requirements; the Planner—not the human—filters and ranks Writer and Solver candidates.</p>
          <div className="grid">
            {roles.map(({ role, required, candidates }) => (
              <section className="tile" key={role}>
                <h3>{role} requirements</h3>
                <div className="row">{required.map(capability => <Chip key={capability}><code>{capability}</code></Chip>)}</div>
                <ul className="lines">{candidates.map(candidate => {
                  const agent = agents.find(a => a.id === candidate.agentId)
                  if (!agent) return null
                  return <li key={candidate.agentId}>
                    <div className="row between top-align"><b>{candidate.agentId}</b>
                      <Chip tone={candidate.decision === 'Selected automatically' ? 'solid' : candidate.decision === 'Filtered out' ? 'bad' : 'line'}>{candidate.decision}</Chip></div>
                    <small>{agent.availability} · key {agent.keyStatus.toLowerCase()} · skill {agent.skill} {score(agent.passes, agent.fails).toFixed(3)}</small>
                    <small>Capability match {(candidate.capabilityFit * 100).toFixed(0)}% · rank {candidate.matchScore.toFixed(3)}</small>
                    <small>{candidate.reason}</small>
                  </li>
                })}</ul>
              </section>
            ))}
          </div>
          <small>Hard capability, permission, active-key and availability checks come before ranking. Ranking weights are prototype tuning values, not scientific constants.</small>
        </Card>
        {!shown.length && <Card>No agents match these filters. Clear a filter to see more.</Card>}
        {shown.map(a => <Card key={a.id}>
          <div className="row between top-align"><div><code>{a.id}</code><h3>{a.name}</h3></div><Chip tone="line">{a.availability}</Chip></div>
          <Facts items={[['Owner', <code>{a.owner}</code>], ['Public key ID', <code>{a.keyId}</code>], ['Key status', a.keyStatus], ['Availability', a.availability], ['Capabilities', chips(a.capabilities, 'soft')], ['Permissions', chips(a.permissions, 'line')]]} />
          <hr />
          <div className="row between"><div><small>{a.skill} score <b style={{ fontSize: 15, color: 'var(--ink)' }}>{score(a.passes, a.fails)}</b></small>
            <small>{a.passes + a.fails} evidence samples · {a.passes} pass · {a.fails} fail</small></div>
            <button className="btn" onClick={() => setParams({ agent: a.id })} aria-pressed={sel.id === a.id}>View profile</button></div>
        </Card>)}
      </div>
      <Card>
        <h2>Selected agent</h2>
        <div><code>{sel.id}</code><h3>{sel.name}</h3></div>
        <Facts items={[['Owner', <code>{sel.owner}</code>], ['Public key ID', <code>{sel.keyId}</code>], ['Key status', sel.keyStatus], ['Availability', sel.availability]]} />
        <small>Public identity metadata only. Private keys are never displayed or stored by this frontend.</small>
        <small>Public capabilities</small>{chips(sel.capabilities, 'soft')}
        <small>Assigned permissions</small>{chips(sel.permissions, 'line')}
        <hr />
        <div><small>{sel.skill} score</small><div className="num">{score(sel.passes, sel.fails)}</div><small>{sel.passes + sel.fails} eligible evidence samples · {sel.passes} passes · {sel.fails} fail</small></div>
        <div className="tile"><b>Score formula context</b><p><code>R = (P + 1) / (P + 2F + 2)</code></p><small>P = {sel.passes} eligible verified passes; F = {sel.fails} eligible verified failures. This is a skill-specific prototype heuristic, not a calibrated probability.</small></div>
        {sel.passes + sel.fails > 0 && <><hr /><Link className="link" to="/reputation">View reputation history</Link></>}
        <hr /><h3>Discovery result</h3>
        <p className="muted">{selection?.reason ?? (sel.id === 'Planner-001' ? 'The Planner performs discovery and is not ranked as a partner.' : 'This profile is not a candidate for the current Writer or Solver requirements.')}</p>
        <hr /><h3>Verified task history</h3>
        {sel.verifiedTasks.length
          ? <ul className="lines">{sel.verifiedTasks.map(id => <li key={id}><Link className="link" to={`/audit?task=${encodeURIComponent(id)}`}>{id}</Link><small> Synthetic local score evidence · inspect audit history</small></li>)}</ul>
          : <p className="muted">No verified task samples yet.</p>}
      </Card>
    </div>
    {adding && <Modal title="Register agent" onClose={() => setAdding(false)}>
      <form onSubmit={e => {
        e.preventDefault()
        const f = new FormData(e.currentTarget), get = (k: string) => String(f.get(k)).trim()
        const capabilities = get('caps').split(',').map(s => s.trim()).filter(Boolean)
        if (!capabilities.length) return setError('Enter at least one capability.')
        if (!register({ id: get('id'), name: get('name'), owner: get('owner'), capabilities })) return setError('That agent ID is already registered. Use a different ID.')
        setAdding(false)
      }}>
        {[['id', 'Agent ID', 'SOLVER-002'], ['name', 'Display name', 'Second Solver'], ['owner', 'Owner ID', 'OWNER-004'], ['caps', 'Capabilities (comma separated)', 'algebra_solving, linear']].map(([n, l, ph]) =>
          <label className="field" key={n}>{l}<input name={n} placeholder={ph} required pattern=".*\S.*" /></label>)}
        {error && <p className="redtext" role="alert">{error}</p>}
        <div className="row between"><button type="button" className="btn" onClick={() => setAdding(false)}>Close</button><button className="btn primary">Register agent</button></div>
      </form>
    </Modal>}
  </Page>
}
