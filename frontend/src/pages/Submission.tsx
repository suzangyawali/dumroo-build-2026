import { useState } from 'react'
import { Download, Printer, Save } from 'lucide-react'
import { Card, Page } from '../ui'

const STORAGE_KEY = 'agenttrust-submission-draft-v1'
const FIELDS = [
  ['systemDesign', 'System design summary', 'What problem does AgentTrust address, and how does its trust chain work?'],
  ['architecture', 'Technical architecture', 'Describe the frontend, planned API/backend, broker, identity, verification and reputation boundaries.'],
  ['omissions', 'What was intentionally left out, and why?', 'Record scope decisions such as no blockchain, payments, public posting, or unrestricted word-problem verification.'],
  ['limitations', 'Known limitations', 'Include prototype reputation limits, owner/Sybil assumptions, supported math scope, cancellation and storage limitations.'],
  ['aiTools', 'AI tools and models actually used', 'Enter actual tools, model identifiers when known, dates and what they helped with. Do not invent or backfill usage.'],
  ['aiMistakes', 'What AI got wrong', 'Describe incorrect suggestions or outputs and how they were identified.'],
  ['developerChanges', 'What the developers changed or rejected', 'Describe human decisions, implementation changes and how they were checked. Never include API keys or private keys.'],
] as const

type FieldName = (typeof FIELDS)[number][0]
type Draft = Record<FieldName, string>
interface LoadedDraft { draft: Draft; notice: string }
const EMPTY: Draft = {
  systemDesign: '', architecture: '', omissions: '', limitations: '',
  aiTools: '', aiMistakes: '', developerChanges: '',
}

function isDraft(value: unknown): value is Draft {
  return typeof value === 'object' && value !== null
    && FIELDS.every(([key]) => typeof (value as Record<string, unknown>)[key] === 'string')
}

function loadDraft(): LoadedDraft {
  let saved: string | null
  try {
    saved = localStorage.getItem(STORAGE_KEY)
  } catch (error) {
    return { draft: EMPTY, notice: `Could not read the saved browser draft: ${error instanceof Error ? error.message : 'storage unavailable'}` }
  }
  if (!saved) return { draft: EMPTY, notice: '' }
  try {
    const parsed: unknown = JSON.parse(saved)
    if (isDraft(parsed)) return { draft: parsed, notice: '' }
    return { draft: EMPTY, notice: 'The saved draft has an invalid shape. It was not loaded; saving will replace it.' }
  } catch (error) {
    return { draft: EMPTY, notice: `The saved draft could not be parsed: ${error instanceof Error ? error.message : 'invalid JSON'}` }
  }
}

export default function Submission() {
  const [loaded] = useState(loadDraft)
  const [draft, setDraft] = useState<Draft>(loaded.draft)
  const [notice, setNotice] = useState(loaded.notice)

  const markdown = () => [
    '# AgentTrust · Hackathon submission notes',
    ...FIELDS.flatMap(([key, title]) => [`## ${title}`, draft[key] || '_Not documented yet._', '']),
  ].join('\n')

  const save = () => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(draft))
      setNotice('Draft saved in this browser only.')
    } catch (error) {
      setNotice(`Could not save this browser draft: ${error instanceof Error ? error.message : 'storage unavailable'}`)
    }
  }

  const download = () => {
    const url = URL.createObjectURL(new Blob([markdown()], { type: 'text/markdown;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'agenttrust-submission-notes.md'
    link.click()
    URL.revokeObjectURL(url)
    setNotice('Submission notes downloaded. Review and condense them for the required one-page submission.')
  }

  return <Page title="Submission notes">
    <Card className="bad-box">
      <h2>Frontend-only draft · not submitted</h2>
      <p>This form is a local drafting aid. It does not submit anything to the hackathon. The team must review every claim and condense the final content to the required one-page submission.</p>
      <p><b>Safety:</b> use synthetic data and test accounts only. Do not enter real personal data, API keys, access tokens, private keys or credentials.</p>
    </Card>
    <Card>
      <h2>Project documentation and AI usage log</h2>
      <p className="muted">Fill in facts from your implementation and team records. AI tool/model fields are intentionally blank; do not infer or fabricate usage details.</p>
      <div className="submission-fields">
        {FIELDS.map(([key, label, prompt]) => <label className="field" key={key}>
          {label}
          <small>{prompt}</small>
          <textarea value={draft[key]} rows={3} onChange={event => {
            setDraft(current => ({ ...current, [key]: event.target.value }))
            setNotice('')
          }} />
        </label>)}
      </div>
      <div className="row between">
        <p className="muted" role="status">{notice || 'Draft stays in this browser unless you download it.'}</p>
        <div className="row">
          <button type="button" className="btn" onClick={() => window.print()}><Printer size={15} />Print</button>
          <button type="button" className="btn" onClick={save}><Save size={15} />Save draft</button>
          <button type="button" className="btn primary" onClick={download}><Download size={15} />Download notes</button>
        </div>
      </div>
    </Card>
  </Page>
}
