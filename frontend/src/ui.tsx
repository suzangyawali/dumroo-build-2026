import { useEffect, useRef, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, BriefcaseBusiness } from 'lucide-react'

export const Card = ({ children, className = '', id }: { children: ReactNode; className?: string; id?: string }) =>
  <section className={`card ${className}`} id={id}>{children}</section>

export type ChipTone = 'soft' | 'solid' | 'line' | 'bad' | 'info' | 'good' | 'warn' | 'square'

export function Chip({ children, tone = 'soft' }: { children: ReactNode; tone?: ChipTone }) {
  return <span className={`chip ${tone}`}>{children}</span>
}

export function Page({ title, mobileTitle, back, sub, actions, children }: {
  title: string
  mobileTitle?: string
  back?: string
  sub?: ReactNode
  actions?: ReactNode
  children: ReactNode
}) {
  useEffect(() => { document.title = `${title} | AgentTrust`; window.scrollTo(0, 0) }, [title])
  return <>
    <p className="crumb">AgentTrust · Social Network for AI Agents</p>
    <div className="row between title">
      <h1 className="row">{back && <Link className="mob" to={back} aria-label="Back"><ArrowLeft size={20} /></Link>}<span className="desk">{title}</span><span className="mob">{mobileTitle ?? title}</span></h1>
      <div className="row">{actions}<span className="row muted workspace"><BriefcaseBusiness size={15} />AgentTrust network</span></div>
    </div>
    {sub && <div className="sub">{sub}</div>}
    {children}
  </>
}

export function Modal({ title, onClose, preventClose = false, children }: { title: string; onClose: () => void; preventClose?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return <dialog ref={ref} onClose={onClose} onCancel={e => { if (preventClose) e.preventDefault() }} aria-label={title}><h2>{title}</h2>{children}</dialog>
}

export const Facts = ({ items, className = '' }: { items: [string, ReactNode][]; className?: string }) =>
  <dl className={`facts ${className}`}>{items.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>

export function statusTone(status: string): ChipTone {
  const s = status.toUpperCase()
  if (['PASS', 'COMPLETED', 'ACCEPTED', 'RECORDED', 'ACTIVE', 'AVAILABLE', 'COMPLETE', 'QUALIFIED', 'VERIFIED PASS', 'SELECTED AUTOMATICALLY'].includes(s)) return 'good'
  if (['FAIL', 'FAILED', 'REJECTED', 'CANCELLED', 'DETECTED', 'REVOKED', 'UNQUALIFIED', 'FILTERED OUT', 'VERIFICATION FAILED', 'VERIFIED FAIL'].includes(s)) return 'bad'
  if (['PAUSED', 'AWAITING_APPROVAL', 'AWAITING APPROVAL', 'PENDING', 'AWAITING PROOF', 'PARTIALLY_MITIGATED', 'BLOCKED'].includes(s)) return s === 'BLOCKED' ? 'info' : 'warn'
  if (['RUNNING', 'VERIFYING', 'ASSIGNED', 'DISCOVERING', 'ELIGIBLE ALTERNATIVE'].includes(s)) return 'info'
  return 'soft'
}
