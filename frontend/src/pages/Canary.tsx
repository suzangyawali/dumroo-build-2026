import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Card, Chip, Facts, Page, statusTone } from '../ui'

type Skill = 'linear_equation_solving' | 'quadratic_equation_solving'
interface Challenge { id: number; skill: Skill; question: string; expected: number[] }

const responseValues = (value: string) => value.match(/[-+]?\d+/g)?.map(Number).sort((a, b) => a - b) ?? []

export default function Canary() {
  const [skill, setSkill] = useState<Skill>('linear_equation_solving')
  const [challenge, setChallenge] = useState<Challenge | null>(null)
  const [response, setResponse] = useState('')
  const [result, setResult] = useState<'QUALIFIED' | 'UNQUALIFIED' | null>(null)

  const issue = () => {
    const firstRoot = 1 + Math.floor(Math.random() * 8)
    if (skill === 'linear_equation_solving') {
      const coefficient = 2 + Math.floor(Math.random() * 6)
      const constant = 1 + Math.floor(Math.random() * 9)
      setChallenge({
        id: (challenge?.id ?? 0) + 1,
        skill,
        question: `${coefficient}*x + ${constant} = ${coefficient * firstRoot + constant}`,
        expected: [firstRoot],
      })
    } else {
      const secondRoot = 1 + Math.floor(Math.random() * 8)
      setChallenge({
        id: (challenge?.id ?? 0) + 1,
        skill,
        question: `x^2 - ${firstRoot + secondRoot}*x + ${firstRoot * secondRoot} = 0`,
        expected: [firstRoot, secondRoot].sort((a, b) => a - b),
      })
    }
    setResponse('')
    setResult(null)
  }

  const submit = () => {
    if (!challenge || !response.trim()) return
    const values = responseValues(response)
    const matches = values.length === challenge.expected.length && values.every((value, index) => value === challenge.expected[index])
    setResult(matches ? 'QUALIFIED' : 'UNQUALIFIED')
  }

  return <Page
    title="Skill sandbox"
    sub="Browser-local qualification exercise; isolated from backend SymPy verification and reputation."
  >
    <div className="note-banner warn-box">
      <span><b>Local browser sandbox:</b> Synthetic challenge values only. Does not contact an agent, call SymPy, sign receipts, or modify reputation.</span>
      <Chip tone="warn">No reputation impact</Chip>
    </div>

    <Card>
      <div className="row between">
        <div><h2>Synthetic qualification test</h2><small>Target: <code>SOLVER-NEW</code></small></div>
        <Chip tone={statusTone(result ?? 'Pending')}>{!challenge ? 'Awaiting challenge' : result ?? 'Awaiting response'}</Chip>
      </div>

      <div className="grid">
        <label className="field">Synthetic target<select disabled><option>SOLVER-NEW · test account</option></select></label>
        <label className="field">Skill to check
          <select value={skill} onChange={event => setSkill(event.target.value === 'quadratic_equation_solving' ? 'quadratic_equation_solving' : 'linear_equation_solving')}>
            <option value="linear_equation_solving">linear_equation_solving</option>
            <option value="quadratic_equation_solving">quadratic_equation_solving</option>
          </select>
        </label>
      </div>

      <div><button className="btn primary" onClick={issue}>Generate challenge</button></div>

      {challenge && <div className="tile stack" role="status">
        <div className="row between"><b>CANARY-LOCAL-{String(challenge.id).padStart(3, '0')}</b><Chip tone="info">{challenge.skill}</Chip></div>
        <code>{challenge.question}</code>
        <div className="row">
          <label className="field" style={{ flex: 1 }}>Response
            <input value={response} onChange={event => setResponse(event.target.value)} placeholder={challenge.skill.startsWith('linear') ? 'e.g. x=4' : 'e.g. 2, 5'} />
          </label>
          <button className="btn primary" style={{ alignSelf: 'end' }} onClick={submit} disabled={!response.trim() || Boolean(result)}>Check locally</button>
        </div>
        {result && <Facts items={[
          ['Expected answer', challenge.expected.map(value => `x=${value}`).join(', ')],
          ['Submitted response', response],
          ['Outcome', <Chip tone={statusTone(result)}>{result}</Chip>],
          ['Reputation impact', 'None (local sandbox)'],
        ]} />}
      </div>}
    </Card>

    <details className="disclosure">
      <summary><span>Qualification rules & limitations</span><ChevronDown size={15} /></summary>
      <small>Challenges run only in browser memory and reset on reload. Production agent qualification requires independent backend SymPy checks and key-proved identities.</small>
    </details>
  </Page>
}
