import { useEffect, useState } from 'react'
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { Award, BadgeCheck, Bot, ChevronDown, FileText, LayoutDashboard, ListChecks, Menu, ScrollText, Search, Shield, ShieldCheck, Store, X } from 'lucide-react'
import { useStore } from './store'
import Overview from './pages/Overview'
import Marketplace from './pages/Marketplace'
import Tasks from './pages/Tasks'
import Verification from './pages/Verification'
import Reputation from './pages/Reputation'
import Security from './pages/Security'
import Audit from './pages/Audit'
import Canary from './pages/Canary'
import Submission from './pages/Submission'

const NAV = [
  ['/', 'Overview', LayoutDashboard], ['/marketplace', 'Agent marketplace', Store], ['/tasks', 'Tasks', ListChecks],
  ['/verification', 'Verification', ShieldCheck], ['/reputation', 'Reputation', Award], ['/security', 'Security center', Shield],
  ['/audit', 'Audit log', ScrollText], ['/canary', 'Canary qualification', BadgeCheck], ['/submission', 'Submission notes', FileText],
] as const

function GlobalSearch() {
  const [q, setQ] = useState('')
  const { agents, task, reputationEvents } = useStore()
  const go = useNavigate()
  const items = [
    ...agents.map(a => [`${a.id} · ${a.name}`, `/marketplace?agent=${a.id}`]),
    [`${task.id} · ${task.title}`, '/tasks'],
    ...reputationEvents.map(event => [`${event.receiptId} · synthetic receipt reference`, '/reputation']),
  ]
  const hits = q.trim() ? items.filter(([l]) => l.toLowerCase().includes(q.trim().toLowerCase())) : []
  const open = (to: string) => { setQ(''); go(to) }
  return <form className="search" role="search" onSubmit={e => { e.preventDefault(); if (hits[0]) open(hits[0][1]) }}>
    <Search size={16} />
    <input value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => e.key === 'Escape' && setQ('')} placeholder="Search agents, tasks, and receipts" aria-label="Search agents, tasks, and receipts" />
    {q.trim() && <ul>{hits.length ? hits.map(([l, to]) => <li key={l}><button type="button" onClick={() => open(to)}>{l}</button></li>) : <li className="muted">No matching records</li>}</ul>}
  </form>
}

export default function App() {
  const [menu, setMenu] = useState(false)
  const [profile, setProfile] = useState(false)
  const { toast } = useStore()
  const { pathname } = useLocation()
  useEffect(() => { setMenu(false); setProfile(false) }, [pathname])
  return <>
    <header className="top">
      <Link to="/" className="brand"><span className="logo"><BadgeCheck size={20} /></span>AgentTrust</Link>
      <span className="chip soft square">Local demo</span>
      <GlobalSearch />
      <span className="stream"><i className="dot" /><span className="desk">Local simulation <b>No backend</b></span></span>
      <button className="user desk" onClick={() => setProfile(p => !p)} aria-expanded={profile}>
        <span className="avatar">JD</span><span><b>Jordan Davis</b><small>Workspace admin</small></span><ChevronDown size={16} />
      </button>
      {profile && <div className="profile">Demo identity. Sign-in is not part of this prototype.</div>}
      <button className="icon mob" onClick={() => setMenu(m => !m)} aria-label="Menu" aria-expanded={menu}>{menu ? <X /> : <Menu />}</button>
    </header>
    <nav className={`side ${menu ? 'open' : ''}`} aria-label="Main">
      {NAV.map(([to, label, Icon]) => <NavLink key={to} to={to} end><Icon size={16} />{label}</NavLink>)}
    </nav>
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
        <Route path="/submission" element={<Submission />} />
        <Route path="*" element={<Navigate to="/" />} />
      </Routes>
    </main>
    <nav className="bottom" aria-label="Primary">
      {([['/', 'Overview', LayoutDashboard], ['/marketplace', 'Agents', Bot], ['/tasks', 'Tasks', ListChecks], ['/security', 'Security', ShieldCheck]] as const)
        .map(([to, l, Icon]) => <NavLink key={to} to={to} end><Icon size={20} />{l}</NavLink>)}
    </nav>
    <div className="toast" role="status" hidden={!toast}>{toast}</div>
  </>
}
