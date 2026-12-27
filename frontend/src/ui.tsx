import { useEffect, useRef, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, BriefcaseBusiness } from 'lucide-react'

export const Card = ({ children, className = '', id }: { children: ReactNode; className?: string; id?: string }) =>
  <section className={`card ${className}`} id={id}>{children}</section>

export function Chip({ children, tone = 'soft' }: { children: ReactNode; tone?: 'soft' | 'solid' | 'line' | 'bad' | 'info' }) {
  return <span className={`chip ${tone}`}>{children}</span>
}

export function Page({ title, mobileTitle, back, sub, children }: { title: string; mobileTitle?: string; back?: string; sub?: ReactNode; children: ReactNode }) {
  useEffect(() => { document.title = `${title} | AgentTrust`; window.scrollTo(0, 0) }, [title])
  return <>
    <p className="crumb">Dumroo Hackathon / Local Demo</p>
    <div className="row between title"><h1 className="row">{back && <Link className="mob" to={back} aria-label="Back"><ArrowLeft size={20} /></Link>}<span className="desk">{title}</span><span className="mob">{mobileTitle ?? title}</span></h1><span className="row muted workspace"><BriefcaseBusiness size={15} />AgentTrust workspace</span></div>
    {sub && <div className="sub">{sub}</div>}
    {children}
  </>
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return <dialog ref={ref} onClose={onClose} aria-label={title}><h2>{title}</h2>{children}</dialog>
}

export const Facts = ({ items, className = '' }: { items: [string, ReactNode][]; className?: string }) =>
  <dl className={`facts ${className}`}>{items.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
