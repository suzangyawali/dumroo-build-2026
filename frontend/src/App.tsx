import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import {
  Award, BadgeCheck, Bot, Check, ChevronDown, Copy, LayoutDashboard, ListChecks,
  LogOut, Menu, ScrollText, Search, Shield, ShieldCheck, Store, X,
} from 'lucide-react'
import { useStore, type TokenKind } from './store'
import { Chip } from './ui'
import Overview from './pages/Overview'
import Marketplace from './pages/Marketplace'
import Tasks from './pages/Tasks'
import Verification from './pages/Verification'
import Reputation from './pages/Reputation'
import Security from './pages/Security'
import Audit from './pages/Audit'
import Canary from './pages/Canary'

const NAV = [
  ['/', 'Overview', LayoutDashboard],
  ['/marketplace', 'Agents', Store],
  ['/tasks', 'Collaborations', ListChecks],
  ['/verification', 'Verification & receipts', ShieldCheck],
  ['/reputation', 'Reputation', Award],
  ['/security', 'Security center', Shield],
  ['/audit', 'Audit & controls', ScrollText],
  ['/canary', 'Skill sandbox', BadgeCheck],
] as const

function GlobalSearch() {
  const [q, setQ] = useState('')
  const [openList, setOpenList] = useState(false)
  const boxRef = useRef<HTMLFormElement>(null)
  const { agents, task, reputationEvents } = useStore()
  const go = useNavigate()
  const items: Array<[string, string, string]> = [
    ...agents.map(a => [`${a.id} · ${a.name}`, 'Agent', `/marketplace?agent=${encodeURIComponent(a.id)}`] as [string, string, string]),
    ...(task.id !== 'TASK-000' ? [[`${task.id} · ${task.title}`, 'Task', '/tasks'] as [string, string, string]] : []),
    ...reputationEvents.map(event => [`${event.receiptId} · ${event.agentId}`, 'Receipt', '/reputation'] as [string, string, string]),
  ]
  const term = q.trim().toLowerCase()
  const hits = term ? items.filter(([label, kind]) => `${label} ${kind}`.toLowerCase().includes(term)).slice(0, 8) : []
  const open = (to: string) => { setQ(''); setOpenList(false); go(to) }

  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setOpenList(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [])

  return <form ref={boxRef} className="search" role="search" onSubmit={e => { e.preventDefault(); if (hits[0]) open(hits[0][2]) }}>
    <Search size={15} className="muted" />
    <input
      value={q}
      onFocus={() => setOpenList(true)}
      onChange={e => { setQ(e.target.value); setOpenList(true) }}
      onKeyDown={e => { if (e.key === 'Escape') { setQ(''); setOpenList(false) } }}
      placeholder="Search agents, tasks, receipts…"
      aria-label="Search agents, tasks, and receipts"
    />
    {openList && term && <ul>
      {hits.length
        ? hits.map(([label, kind, to], idx) => <li key={`${kind}-${label}-${idx}`}>
          <button type="button" onClick={() => open(to)}><span>{label}</span><Chip tone="soft">{kind}</Chip></button>
        </li>)
        : <li className="muted">No matching records</li>}
    </ul>}
  </form>
}

export default function App() {
  const [menu, setMenu] = useState(false)
  const [profile, setProfile] = useState(false)
  const [teacherInput, setTeacherInput] = useState('')
  const [adminInput, setAdminInput] = useState('')
  const [copiedToken, setCopiedToken] = useState<TokenKind | null>(null)
  const profileRef = useRef<HTMLDivElement>(null)
  const copyTimer = useRef<number | undefined>(undefined)
  const {
    toast, setToast, apiStatus, apiError, agentMode,
    sessionActor, sessionAdminActor, sessionRoleLabel, authSubmitting, demoCredentials,
    enterAgentTrust, disconnect,
  } = useStore()
  const { pathname } = useLocation()
  useEffect(() => { setMenu(false); setProfile(false) }, [pathname])
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (profile && profileRef.current && !profileRef.current.contains(event.target as Node)) setProfile(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [profile])
  useEffect(() => () => {
    if (copyTimer.current !== undefined) window.clearTimeout(copyTimer.current)
  }, [])
  const connected = apiStatus === 'connected'

  const copyToken = async (kind: TokenKind, token: string) => {
    try {
      await navigator.clipboard.writeText(token)
      setCopiedToken(kind)
      setToast(`${kind === 'demo_admin' ? 'DEMO_ADMIN_TOKEN' : 'TEACHER_DEMO_TOKEN'} copied`)
      if (copyTimer.current !== undefined) window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopiedToken(null), 2000)
    } catch {
      setToast('Clipboard unavailable; select and copy from the token field.')
    }
  }

  const loginChipLabel = authSubmitting || apiStatus === 'connecting'
    ? 'Connecting…'
    : apiStatus === 'error'
      ? 'Error'
      : 'Disconnected'

  return <>
    <header className="top">
      <Link to="/" className="brand"><span className="logo"><BadgeCheck size={18} /></span>AgentTrust</Link>
      <Chip tone={agentMode === 'groq' ? 'info' : 'square'}>{agentMode === 'groq' ? 'Groq mode' : 'Mock mode'}</Chip>
      {connected && <Chip tone="good">{sessionRoleLabel || 'Demo User + Admin'}</Chip>}
      <GlobalSearch />
      <span className="stream"><i className={`dot ${connected ? 'online' : ''}`} /><span className="desk">Backend <b>{connected ? 'Connected' : apiStatus === 'disconnected' ? 'Disconnected' : apiStatus}</b></span></span>
      <div ref={profileRef} style={{ position: 'relative' }}>
        <button className="user" onClick={() => setProfile(p => !p)} aria-expanded={profile} aria-label="Session credentials">
          <span className="avatar">{connected ? 'UA' : 'OP'}</span>
          <span>
            <b>{connected ? (sessionRoleLabel || 'Demo User + Admin') : 'Not signed in'}</b>
            <small>{connected ? `${sessionActor || 'TEACHER-001'} · ${sessionAdminActor || 'DEMO-ADMIN'}` : 'Disconnected'}</small>
          </span>
          <ChevronDown size={15} />
        </button>
        {profile && <div className="profile" style={{ right: 0, top: 48 }}>
          <div className="row between"><b>{sessionRoleLabel || 'Demo User + Admin'}</b><Chip tone="good">Unified session</Chip></div>
          <div className="tile">
            <div className="row between"><small>User actor</small><code>{sessionActor || 'TEACHER-001'}</code></div>
            <div className="row between"><small>Admin actor</small><code>{sessionAdminActor || 'DEMO-ADMIN'}</code></div>
            <div className="row between"><small>Network, tasks &amp; attacks</small><Chip tone="good">Allowed</Chip></div>
            <div className="row between"><small>Internal admin endpoints</small><Chip tone="good">Allowed</Chip></div>
          </div>
          <small>Both validated tokens stay in React memory only and clear on reload or log out.</small>
          <hr />
          <button
            type="button"
            className="btn wide"
            onClick={() => {
              setProfile(false)
              setTeacherInput('')
              setAdminInput('')
              disconnect()
            }}
          >
            <LogOut size={14} />Log out
          </button>
        </div>}
      </div>
      <button className="icon mob" onClick={() => setMenu(m => !m)} aria-label="Menu" aria-expanded={menu}>{menu ? <X /> : <Menu />}</button>
    </header>

    <nav className={`side ${menu ? 'open' : ''}`} aria-label="Main">
      {NAV.map(([to, label, Icon]) => <NavLink key={to} to={to} end={to === '/'}><Icon size={16} />{label}</NavLink>)}
    </nav>

    {!connected && <div className="connection-overlay">
      <form
        className="connection-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="login-title"
        onSubmit={event => {
          event.preventDefault()
          void enterAgentTrust(teacherInput, adminInput)
        }}
      >
        <div className="row between top-align">
          <div className="row">
            <span className="logo"><BadgeCheck size={18} /></span>
            <div>
              <h1 id="login-title">AgentTrust Demo Login</h1>
              <small className="muted">Unified AgentTrust Network Access</small>
            </div>
          </div>
          <Chip tone={apiStatus === 'error' ? 'bad' : 'soft'}>{loginChipLabel}</Chip>
        </div>

        <div className="role-summary">
          <div className="row between">
            <b>Demo User + Admin</b>
            <Chip tone="good">Unified access</Chip>
          </div>
          <small>Full AgentTrust network access with user and administrative permissions.</small>
        </div>

        {demoCredentials.error && <div className="tile bad-box" role="alert"><small className="redtext">{demoCredentials.error}</small></div>}
        {!demoCredentials.loading && !demoCredentials.enabled && !demoCredentials.error && (
          <div className="tile">
            <small>Public credential display is disabled (<code>EXPOSE_DEMO_CREDENTIALS=false</code>). Enter both configured backend tokens below to connect.</small>
          </div>
        )}

        <div className="cred-columns">
          <div className="cred-section">
            <h3>Demo User Token</h3>
            {demoCredentials.enabled && (
              <div className="field">
                <small className="muted">Configured <code>TEACHER_DEMO_TOKEN</code></small>
                {demoCredentials.teacherDemoToken ? (
                  <div className="copy-row">
                    <input
                      type="text"
                      className="token-display"
                      readOnly
                      value={demoCredentials.teacherDemoToken}
                      aria-label="Configured TEACHER_DEMO_TOKEN"
                      onFocus={e => e.currentTarget.select()}
                    />
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => void copyToken('demo_user', demoCredentials.teacherDemoToken!)}
                    >
                      {copiedToken === 'demo_user' ? <Check size={13} /> : <Copy size={13} />}
                      {copiedToken === 'demo_user' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                ) : (
                  <small className="muted"><code>TEACHER_DEMO_TOKEN</code> is not configured.</small>
                )}
              </div>
            )}
            <label className="field">
              Paste Demo User token
              <input
                type={demoCredentials.enabled ? 'text' : 'password'}
                autoComplete="off"
                spellCheck={false}
                value={teacherInput}
                onChange={event => setTeacherInput(event.target.value)}
                placeholder="Paste TEACHER_DEMO_TOKEN"
                required
              />
            </label>
          </div>

          <div className="cred-section">
            <h3>Demo Admin Token</h3>
            {demoCredentials.enabled && (
              <div className="field">
                <small className="muted">Configured <code>DEMO_ADMIN_TOKEN</code></small>
                {demoCredentials.demoAdminToken ? (
                  <div className="copy-row">
                    <input
                      type="text"
                      className="token-display"
                      readOnly
                      value={demoCredentials.demoAdminToken}
                      aria-label="Configured DEMO_ADMIN_TOKEN"
                      onFocus={e => e.currentTarget.select()}
                    />
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => void copyToken('demo_admin', demoCredentials.demoAdminToken!)}
                    >
                      {copiedToken === 'demo_admin' ? <Check size={13} /> : <Copy size={13} />}
                      {copiedToken === 'demo_admin' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                ) : (
                  <small className="muted"><code>DEMO_ADMIN_TOKEN</code> is not configured.</small>
                )}
              </div>
            )}
            <label className="field">
              Paste Demo Admin token
              <input
                type={demoCredentials.enabled ? 'text' : 'password'}
                autoComplete="off"
                spellCheck={false}
                value={adminInput}
                onChange={event => setAdminInput(event.target.value)}
                placeholder="Paste DEMO_ADMIN_TOKEN"
                required
              />
            </label>
          </div>
        </div>

        {apiError && <div className="tile bad-box" role="alert"><small className="redtext">{apiError}</small></div>}

        <button
          className="btn primary wide"
          type="submit"
          disabled={authSubmitting || apiStatus === 'connecting'}
        >
          {authSubmitting || apiStatus === 'connecting' ? 'Connecting…' : 'Enter AgentTrust'}
        </button>
      </form>
    </div>}

    <main>
      <Routes>
        <Route path="/" element={<Overview />} />
        <Route path="/marketplace" element={<Marketplace />} />
        <Route path="/tasks" element={<Tasks />} />
        <Route path="/verification" element={<Verification />} />
        <Route path="/reputation" element={<Reputation />} />
        <Route path="/security" element={<Security />} />
        <Route path="/audit" element={<Audit />} />
        <Route path="/canary" element={<Canary />} />
        <Route path="*" element={<Navigate to="/" />} />
      </Routes>
    </main>

    <nav className="bottom" aria-label="Primary">
      {([['/', 'Overview', LayoutDashboard], ['/marketplace', 'Agents', Bot], ['/tasks', 'Tasks', ListChecks], ['/security', 'Security', ShieldCheck]] as const)
        .map(([to, l, Icon]) => <NavLink key={to} to={to} end={to === '/'}><Icon size={20} />{l}</NavLink>)}
    </nav>
    <div className="toast" role="status" hidden={!toast}>{toast}</div>
  </>
}
