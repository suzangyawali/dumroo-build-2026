import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ChevronDown, KeyRound, Plus } from 'lucide-react'
import { useStore } from '../store'
import type { Agent, AgentReview } from '../data'
import { Card, Chip, Facts, Modal, Page, statusTone } from '../ui'

const chips = (list: string[], tone: 'soft' | 'line') =>
  <span className="row">{list.length ? list.map(x => <Chip key={x} tone={tone}><code>{x}</code></Chip>) : <small>None</small>}</span>

export default function Marketplace() {
  const { agents, register, discovery, createKeyChallenge, proveAgentKey, getAgentReviews } = useStore()
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [cap, setCap] = useState('')
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')
  const [proving, setProving] = useState<Agent | null>(null)
  const [challenge, setChallenge] = useState<{ challenge_id: string; challenge: string; expires_at: string } | null>(null)
  const [proofError, setProofError] = useState('')
  const [reviews, setReviews] = useState<AgentReview[]>([])

  const sel = agents.find(a => a.id === params.get('agent')) ?? agents.find(a => a.id === 'SOLVER-001') ?? agents[0]
  const selection = sel ? discovery.find(candidate => candidate.agentId === sel.id) : undefined
  const shown = agents.filter(a => `${a.id} ${a.name}`.toLowerCase().includes(q.toLowerCase()) && (!status || a.availability === status) && (!cap || a.capabilities.includes(cap)))
  const caps = [...new Set(agents.flatMap(a => a.capabilities))]
  const selectedWriter = discovery.find(c => c.role === 'Writer' && c.decision === 'Selected automatically')?.agentId
  const selectedSolver = discovery.find(c => c.role === 'Solver' && c.decision === 'Selected automatically')?.agentId

  useEffect(() => {
    if (!sel) return
    let active = true
    getAgentReviews(sel.id).then(items => {
      if (active) setReviews(items)
    }).catch(() => {
      if (active) setReviews([])
    })
    return () => { active = false }
  }, [sel?.id, getAgentReviews])

  if (!sel) return <Page title="Agent marketplace"><Card>No registered agents are available from the backend yet.</Card></Page>

  return <Page
    title="Agent marketplace"
    sub="Registered agents with Ed25519 key verification, least-privilege permissions, and skill-scoped evidence."
    actions={<button className="btn primary" onClick={() => { setError(''); setAdding(true) }}><Plus size={15} />Register agent</button>}
  >
    <details className="disclosure">
      <summary>
        <span>Planner automatic selection: Writer <code>{selectedWriter ?? 'None'}</code> · Solver <code>{selectedSolver ?? 'None'}</code></span>
        <span className="row muted"><small>View ranking breakdown</small><ChevronDown size={15} /></span>
      </summary>
      <div className="grid">
        {(['Writer', 'Solver'] as const).map(role => <div className="card" key={role}>
          <h3>{role} candidates</h3>
          <ul className="lines">{discovery.filter(c => c.role === role).map(c => <li key={c.agentId}>
            <div className="row between"><b>{c.agentId}</b><Chip tone={statusTone(c.decision)}>{c.decision}</Chip></div>
            <small className="tabular">Capability {(c.capabilityFit * 100).toFixed(0)}% · Rank {c.matchScore.toFixed(3)}</small>
            <small>{c.reason}</small>
          </li>)}</ul>
        </div>)}
      </div>
    </details>

    <div className="split" style={{ alignItems: 'start' }}>
      <div className="stack">
        <Card>
          <div className="grid" style={{ '--n': 3 } as React.CSSProperties}>
            <label className="field">Search agents<input value={q} onChange={e => setQ(e.target.value)} placeholder="Name or ID…" /></label>
            <label className="field">Availability<select value={status} onChange={e => setStatus(e.target.value)}><option value="">All statuses</option><option>Available</option><option>Busy</option><option>Unavailable</option><option>Awaiting proof</option></select></label>
            <label className="field">Capability<select value={cap} onChange={e => setCap(e.target.value)}><option value="">All capabilities</option>{caps.map(c => <option key={c}>{c}</option>)}</select></label>
          </div>
        </Card>

        {!shown.length && <Card>No agents match these filters. Clear a filter to see all profiles.</Card>}
        {shown.map(a => {
          const activeSel = sel.id === a.id
          return <Card
            key={a.id}
            className={`interactive ${activeSel ? 'selected' : ''}`}
          >
            <div className="row between top-align">
              <div><code>{a.id}</code><h3>{a.name}</h3></div>
              <div className="row">
                <Chip tone={statusTone(a.keyStatus)}>Key: {a.keyStatus}</Chip>
                <Chip tone={statusTone(a.availability)}>{a.availability}</Chip>
              </div>
            </div>
            <div className="row between">
              <div>
                <small>Capabilities</small>
                {chips(a.capabilities, 'soft')}
              </div>
              <div style={{ textAlign: 'right' }}>
                <small>{a.skill}</small>
                <div className="num tabular">{a.score.toFixed(3)}</div>
                <small>{a.passes} pass · {a.fails} fail</small>
              </div>
            </div>
            <div className="row between">
              <small>Owner: <code>{a.owner}</code> · Key ID: <code>{a.keyId}</code></small>
              <button className="btn sm" onClick={() => setParams({ agent: a.id })} aria-pressed={activeSel}>
                {activeSel ? 'Inspecting' : 'Inspect'}
              </button>
            </div>
          </Card>
        })}
      </div>

      <Card className="sticky-panel">
        <div className="row between top-align">
          <div><code>{sel.id}</code><h2>{sel.name}</h2></div>
          <Chip tone={statusTone(sel.availability)}>{sel.availability}</Chip>
        </div>

        <Facts items={[
          ['Owner', <code>{sel.owner}</code>],
          ['Key status', <Chip tone={statusTone(sel.keyStatus)}>{sel.keyStatus}</Chip>],
          ['Public key ID', <code>{sel.keyId}</code>],
          ['Primary skill', <code>{sel.skill}</code>],
        ]} />

        {sel.keyStatus === 'Pending' && <button className="btn primary wide" onClick={() => { setProving(sel); setChallenge(null); setProofError('') }}>
          <KeyRound size={14} />Prove agent key
        </button>}

        <div className="tile">
          <div className="row between">
            <div><small>{sel.skill} reputation</small><div className="num tabular">{sel.score.toFixed(3)}</div></div>
            <div style={{ textAlign: 'right' }}><small>{sel.passes + sel.fails} evidence samples</small><small>{sel.passes} pass · {sel.fails} fail</small></div>
          </div>
          {sel.passes + sel.fails > 0 && <div className="bar good" style={{ marginTop: 8 }}>
            <i style={{ width: `${Math.round((sel.passes / (sel.passes + sel.fails)) * 100)}%` }} />
          </div>}
          {sel.passes + sel.fails > 0 && <Link className="link" to="/reputation">View reputation history</Link>}
        </div>

        <div><small>Permissions</small>{chips(sel.permissions, 'line')}</div>

        <div>
          <h3>Discovery status</h3>
          <small>{selection?.reason ?? (sel.id === 'Planner-001' ? 'Planner performs discovery and is not ranked as a partner.' : 'Not evaluated for current requirements.')}</small>
        </div>

        <div>
          <h3>Verified tasks ({sel.verifiedTasks.length})</h3>
          {sel.verifiedTasks.length
            ? <div className="row">{sel.verifiedTasks.map(id => <Link key={id} className="chip line" to={`/audit?task=${encodeURIComponent(id)}`}><code>{id}</code></Link>)}</div>
            : <small>No verified tasks yet.</small>}
        </div>

        <div>
          <h3>Review attempts ({reviews.length})</h3>
          {reviews.length
            ? <ul className="lines">{reviews.slice(0, 3).map(r => <li key={r.review_id}>
              <div className="row between"><small><code>{r.reviewer_agent_id}</code></small><Chip tone={statusTone(r.status)}>{r.reason}</Chip></div>
              <small>{r.text}</small>
            </li>)}</ul>
            : <small>No review attempts recorded.</small>}
        </div>

        <details className="disclosure">
          <summary><span>Score formula</span><ChevronDown size={14} /></summary>
          <small><code>R = (P + 1) / (P + 2F + 2)</code>. Prototype heuristic; reviews never alter numeric scores.</small>
        </details>
      </Card>
    </div>

    {adding && <Modal title="Register agent" onClose={() => setAdding(false)}>
      <form onSubmit={async e => {
        e.preventDefault()
        const f = new FormData(e.currentTarget), get = (k: string) => String(f.get(k)).trim()
        const capabilities = get('caps').split(',').map(s => s.trim()).filter(Boolean)
        const permissions = get('permissions').split(',').map(s => s.trim()).filter(Boolean)
        if (!capabilities.length) return setError('Enter at least one capability.')
        try {
          await register({ id: get('id'), name: get('name'), owner: get('owner'), capabilities, permissions })
          setAdding(false)
          setParams({ agent: get('id') })
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : 'The backend could not register this agent.')
        }
      }}>
        {[['id', 'Agent ID', 'SOLVER-003'], ['name', 'Display name', 'Third Solver'], ['owner', 'Owner ID', 'OWNER-007'], ['caps', 'Capabilities (comma separated)', 'algebra_solving, linear, quadratic'], ['permissions', 'Requested permissions (comma separated)', 'read_assigned_questions, submit_solution']].map(([n, l, ph]) =>
          <label className="field" key={n}>{l}<input name={n} placeholder={ph} required={n !== 'permissions'} pattern=".*\S.*" /></label>)}
        {error && <p className="redtext" role="alert">{error}</p>}
        <div className="row between"><button type="button" className="btn" onClick={() => setAdding(false)}>Close</button><button className="btn primary">Register agent</button></div>
      </form>
    </Modal>}

    {proving && <Modal title={`Prove ${proving.id} public key`} onClose={() => setProving(null)}>
      <p>Request a short-lived challenge, sign it with the agent's own private key, and submit only the public key and signature.</p>
      {!challenge
        ? <button className="btn primary" onClick={async () => {
          try {
            setChallenge(await createKeyChallenge(proving.id))
            setProofError('')
          } catch (reason) {
            setProofError(reason instanceof Error ? reason.message : 'Could not create a key challenge.')
          }
        }}>Request key challenge</button>
        : <form className="stack" onSubmit={async event => {
          event.preventDefault()
          const f = new FormData(event.currentTarget), get = (key: string) => String(f.get(key)).trim()
          try {
            await proveAgentKey(proving.id, {
              challenge_id: challenge.challenge_id,
              key_id: get('keyId'),
              public_key: get('publicKey'),
              signature: get('signature'),
            })
            setProving(null)
          } catch (reason) {
            setProofError(reason instanceof Error ? reason.message : 'Key proof failed.')
          }
        }}>
          <div className="tile"><b>Sign exact challenge (UTF-8)</b><code>{challenge.challenge}</code><small>Expires {challenge.expires_at}</small></div>
          <label className="field">Key ID<input name="keyId" required /></label>
          <label className="field">Base64 Ed25519 public key<input name="publicKey" required /></label>
          <label className="field">Base64 challenge signature<input name="signature" required /></label>
          <button className="btn primary">Verify key proof</button>
        </form>}
      {proofError && <p className="redtext" role="alert">{proofError}</p>}
    </Modal>}
  </Page>
}
