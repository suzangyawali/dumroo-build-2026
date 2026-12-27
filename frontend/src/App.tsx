import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import {
  Award, BadgeCheck, Bot, ChevronDown, LayoutDashboard, ListChecks,
  LogOut, Menu, ScrollText, Search, Shield, ShieldCheck, Store, X,
} from 'lucide-react'
import { useStore } from './store'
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
  ['/marketplace', 'Agent marketplace', Store],
  ['/tasks', 'Tasks', ListChecks],
  ['/verification', 'Verification', ShieldCheck],
  ['/reputation', 'Reputation', Award],
  ['/security', 'Security center', Shield],
  ['/audit', 'Audit log', ScrollText],
  ['/canary', 'Canary qualification', BadgeCheck],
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
  const [adminDraft, setAdminDraft] = useState('')
  const profileRef = useRef<HTMLDivElement>(null)
  const {
    toast, apiStatus, apiError, agentMode, adminTokenPresent,
    setDemoAdminToken, setCredentials, disconnect,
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
  const connected = apiStatus === 'connected'

  return <>
    <header className="top">
      <Link to="/" className="brand"><span className="logo"><BadgeCheck size={18} /></span>AgentTrust</Link>
      <Chip tone={agentMode === 'groq' ? 'info' : 'square'}>{agentMode === 'groq' ? 'Groq mode' : 'Mock mode'}</Chip>
      <GlobalSearch />
      <span className="stream"><i className={`dot ${connected ? 'online' : ''}`} /><span className="desk">Backend <b>{connected ? 'Connected' : apiStatus}</b></span></span>
      <div ref={profileRef} className="desk" style={{ position: 'relative' }}>
        <button className="user" onClick={() => setProfile(p => !p)} aria-expanded={profile}>
          <span className="avatar">DT</span>
          <span><b>Demo teacher</b><small>{adminTokenPresent ? 'Teacher + Admin' : 'Teacher session'}</small></span>
          <ChevronDown size={15} />
        </button>
        {profile && <div className="profile" style={{ right: 0, top: 48 }}>
          <div className="row between"><b>Session credentials</b><Chip tone="good">In memory</Chip></div>
          <div className="tile">
            <div className="row between"><small>Teacher token</small><Chip tone="good">Connected</Chip></div>
            <div className="row between"><small>Demo-admin token</small><Chip tone={adminTokenPresent ? 'good' : 'warn'}>{adminTokenPresent ? 'Active' : 'Not entered'}</Chip></div>
          </div>
          <form onSubmit={event => {
            event.preventDefault()
            setDemoAdminToken(adminDraft)
            setAdminDraft('')
          }}>
            <label className="field">Demo-admin bearer token
              <input type="password" autoComplete="off" value={adminDraft} onChange={event => setAdminDraft(event.target.value)} placeholder="Paste backend DEMO_ADMIN_TOKEN" />
            </label>
            <div className="row">
              <button className="btn primary" style={{ flex: 1 }} type="submit" disabled={!adminDraft.trim()}>Save admin token</button>
              {adminTokenPresent && <button className="btn" type="button" onClick={() => setDemoAdminToken('')}>Clear</button>}
            </div>
          </form>
          <small>Tokens stay in browser memory only and are cleared on reload.</small>
          <hr />
          <button type="button" className="btn wide" onClick={() => { setProfile(false); disconnect() }}><LogOut size={14} />Disconnect session</button>
        </div>}
      </div>
      <button className="icon mob" onClick={() => setMenu(m => !m)} aria-label="Menu" aria-expanded={menu}>{menu ? <X /> : <Menu />}</button>
    </header>

    <nav className={`side ${menu ? 'open' : ''}`} aria-label="Main">
      {NAV.map(([to, label, Icon]) => <NavLink key={to} to={to} end={to === '/'}><Icon size={16} />{label}</NavLink>)}
    </nav>

    {!connected && <div className="connection-overlay">
      <form className="connection-card" onSubmit={event => {
        event.preventDefault()
        setCredentials(teacherInput, adminInput)
      }}>
        <div className="row between">
          <div className="row"><span className="logo"><BadgeCheck size={18} /></span><h1>Connect to AgentTrust</h1></div>
          <Chip tone={apiStatus === 'error' ? 'bad' : 'soft'}>{apiStatus === 'connecting' ? 'Connecting…' : apiStatus}</Chip>
        </div>
        <p>Enter your backend demo tokens from <code>backend/.env</code>. Tokens stay in React memory only.</p>
        <label className="field">Teacher bearer token<input type="password" autoComplete="off" value={teacherInput} onChange={event => setTeacherInput(event.target.value)} placeholder="TEACHER_DEMO_TOKEN" required /></label>
        <label className="field">Demo-admin token <small>Optional · required for Security Center attack demos</small><input type="password" autoComplete="off" value={adminInput} onChange={event => setAdminInput(event.target.value)} placeholder="DEMO_ADMIN_TOKEN" /></label>
        {apiError && <div className="tile bad-box" role="alert"><small className="redtext">{apiError}</small></div>}
        <button className="btn primary wide" disabled={apiStatus === 'connecting'}>{apiStatus === 'connecting' ? 'Connecting…' : 'Connect to workspace'}</button>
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
