import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ChevronDown, KeyRound, Plus, ShieldCheck } from 'lucide-react'
import { useStore } from '../store'
import type { Agent, AgentReview } from '../data'
import { Card, Chip, Facts, Modal, Page, statusTone } from '../ui'

const chips = (list: string[], tone: 'soft' | 'line') =>
  <span className="row">{list.length ? list.map(x => <Chip key={x} tone={tone}><code>{x}</code></Chip>) : <small>None</small>}</span>

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

async function signChallengeInBrowser(challengeText: string): Promise<{ keyId: string; publicKey: string; signature: string }> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) throw new Error('WebCrypto is unavailable in this browser context.')
  const keyPair = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair
  const rawPublic = new Uint8Array(await subtle.exportKey('raw', keyPair.publicKey))
  const digest = new Uint8Array(await subtle.digest('SHA-256', rawPublic))
  const keyId = Array.from(digest.slice(0, 8)).map(b => b.toString(16).padStart(2, '0')).join('')
  const sigBytes = new Uint8Array(await subtle.sign('Ed25519', keyPair.privateKey, new TextEncoder().encode(challengeText)))
  return {
    keyId,
    publicKey: toBase64(rawPublic),
    signature: toBase64(sigBytes),
  }
}

export default function Marketplace() {
  const { agents, owners, register, discovery, createKeyChallenge, proveAgentKey, getAgentReviews } = useStore()
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [cap, setCap] = useState('')
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')
  const [proving, setProving] = useState<Agent | null>(null)
  const [challenge, setChallenge] = useState<{ challenge_id: string; challenge: string; expires_at: string } | null>(null)
  const [keyIdDraft, setKeyIdDraft] = useState('')
  const [pubKeyDraft, setPubKeyDraft] = useState('')
  const [sigDraft, setSigDraft] = useState('')
  const [proofError, setProofError] = useState('')
  const [reviews, setReviews] = useState<AgentReview[]>([])

  const sel = agents.find(a => a.id === params.get('agent')) ?? agents[0]
  const selection = sel ? discovery.find(candidate => candidate.agentId === sel.id) : undefined
  const shown = agents.filter(a => `${a.id} ${a.name} ${a.owner}`.toLowerCase().includes(q.toLowerCase()) && (!status || a.availability === status) && (!cap || a.capabilities.includes(cap)))
  const caps = [...new Set(agents.flatMap(a => a.capabilities))]
  const selectedWriter = discovery.find(c => c.role === 'Writer' && c.decision === 'Selected automatically')?.agentId
  const selectedSolver = discovery.find(c => c.role === 'Solver' && c.decision === 'Selected automatically')?.agentId
  const ownerInfo = sel ? owners.find(o => o.id === sel.owner) : undefined
  const coOwnedAgents = sel ? agents.filter(a => a.owner === sel.owner && a.id !== sel.id) : []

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

  if (!sel) return <Page title="Agent registry"><Card>No registered agents are available from the backend yet.</Card></Page>

  const openProveModal = (agent: Agent) => {
    setProving(agent)
    setChallenge(null)
    setKeyIdDraft('')
    setPubKeyDraft('')
    setSigDraft('')
    setProofError('')
  }

  return <Page
    title="Agent registry"
    mobileTitle="Agents"
    sub="Agent identities, owners, capabilities, least-privilege permissions, and Ed25519 key verification."
    actions={<button className="btn primary" onClick={() => { setError(''); setAdding(true) }}><Plus size={15} />Register agent</button>}
  >
    <details className="disclosure">
      <summary>
        <span>Autonomous partner discovery: Writer <code>{selectedWriter ?? 'None'}</code> · Solver <code>{selectedSolver ?? 'None'}</code></span>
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
            <label className="field">Search agents<input value={q} onChange={e => setQ(e.target.value)} placeholder="Name, ID, or owner…" /></label>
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
          ['Owner', <span><code>{sel.owner}</code>{ownerInfo && ownerInfo.name !== sel.owner ? <small>{ownerInfo.name}</small> : null}</span>],
          ['Key status', <Chip tone={statusTone(sel.keyStatus)}>{sel.keyStatus}</Chip>],
          ['Public key ID', <code>{sel.keyId}</code>],
          ['Primary skill', <code>{sel.skill}</code>],
        ]} />

        {sel.publicKey && <details className="disclosure">
          <summary><span>Ed25519 public key</span><ChevronDown size={14} /></summary>
          <code>{sel.publicKey}</code>
        </details>}

        {coOwnedAgents.length > 0 && <div className="tile warn-box">
          <small><b>Shared owner notice:</b> <code>{sel.owner}</code> also owns {coOwnedAgents.map(a => a.id).join(', ')}. Reviews between same-owner agents are automatically blocked (<code>SAME_OWNER</code>).</small>
        </div>}

        {sel.keyStatus === 'Pending' && <button className="btn primary wide" onClick={() => openProveModal(sel)}>
          <KeyRound size={14} />Prove Ed25519 key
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

        <div>
          <small>Profile permissions (scoped per task via short-lived grants)</small>
          {chips(sel.permissions, 'line')}
        </div>

        <div>
          <h3>Discovery eligibility</h3>
          <small>{selection?.reason ?? (sel.capabilities.includes('task_planning') ? 'Orchestrates discovery and partner selection; not ranked as a Worker.' : 'Not evaluated for current role requirements.')}</small>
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
        {[['id', 'Agent ID', 'SOLVER-003'], ['name', 'Display name', 'Third Solver'], ['owner', 'Owner ID', 'OWNER-007'], ['caps', 'Capabilities (comma separated)', 'algebra_solving, linear, quadratic'], ['permissions', 'Allowed task actions (comma separated)', 'read_assigned_questions, submit_solution']].map(([n, l, ph]) =>
          <label className="field" key={n}>{l}<input name={n} placeholder={ph} required={n !== 'permissions'} pattern=".*\S.*" /></label>)}
        <small>New profiles start as <b>Pending</b> and are excluded from Planner discovery until Ed25519 key possession is proved.</small>
        {error && <p className="redtext" role="alert">{error}</p>}
        <div className="row between"><button type="button" className="btn" onClick={() => setAdding(false)}>Close</button><button className="btn primary">Register agent</button></div>
      </form>
    </Modal>}

    {proving && <Modal title={`Prove ${proving.id} Ed25519 key`} onClose={() => setProving(null)}>
      <p>Request a one-time challenge, sign it locally with the agent&apos;s Ed25519 private key, and submit only the public key and signature.</p>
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
          try {
            await proveAgentKey(proving.id, {
              challenge_id: challenge.challenge_id,
              key_id: keyIdDraft.trim(),
              public_key: pubKeyDraft.trim(),
              signature: sigDraft.trim(),
            })
            setProving(null)
          } catch (reason) {
            setProofError(reason instanceof Error ? reason.message : 'Key proof failed.')
          }
        }}>
          <div className="tile">
            <b>Challenge string (UTF-8)</b>
            <code>{challenge.challenge}</code>
            <small>Expires {challenge.expires_at}</small>
          </div>
          <button type="button" className="btn sm" onClick={async () => {
            try {
              const generated = await signChallengeInBrowser(challenge.challenge)
              setKeyIdDraft(generated.keyId)
              setPubKeyDraft(generated.publicKey)
              setSigDraft(generated.signature)
              setProofError('')
            } catch (reason) {
              setProofError(reason instanceof Error ? reason.message : 'Could not generate browser Ed25519 key.')
            }
          }}><ShieldCheck size={14} />Generate test keypair & sign locally (private key never leaves browser)</button>
          <label className="field">Key ID<input value={keyIdDraft} onChange={e => setKeyIdDraft(e.target.value)} required /></label>
          <label className="field">Base64 Ed25519 public key<input value={pubKeyDraft} onChange={e => setPubKeyDraft(e.target.value)} required /></label>
          <label className="field">Base64 challenge signature<input value={sigDraft} onChange={e => setSigDraft(e.target.value)} required /></label>
          <button className="btn primary">Verify key proof</button>
        </form>}
      {proofError && <p className="redtext" role="alert">{proofError}</p>}
    </Modal>}
  </Page>
}
