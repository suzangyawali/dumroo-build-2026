import { useState } from 'react'
import { Card, Chip, Facts, Page } from '../ui'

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

  return <Page title="Canary qualification">
    <Card className="bad-box">
      <h2>Controlled canary demonstration</h2>
      <p>This browser-only challenge generator uses synthetic values and performs a simple local answer comparison. It does not contact an agent, use SymPy, sign a receipt, or change reputation.</p>
    </Card>
    <Card><h2>Issue a synthetic qualification challenge</h2>
      <Facts className="three" items={[
        ['Test account', <code>SOLVER-NEW</code>],
        ['Status', <Chip>{!challenge ? 'Awaiting challenge' : result ?? 'Awaiting response'}</Chip>],
        ['Reputation impact', 'None'],
      ]} />
      <div className="grid">
        <label className="field">Synthetic target<select disabled><option>SOLVER-NEW · test account</option></select><small>No registered or external agent receives this challenge.</small></label>
        <label className="field">Capability to check<select value={skill} onChange={event => setSkill(event.target.value === 'quadratic_equation_solving' ? 'quadratic_equation_solving' : 'linear_equation_solving')}><option value="linear_equation_solving">linear_equation_solving</option><option value="quadratic_equation_solving">quadratic_equation_solving</option></select><small>Qualification is limited to the selected skill.</small></label>
      </div>
      <div className="row control-actions"><button className="btn primary" onClick={issue}>Generate new challenge</button></div>
      {challenge && <div className="tile stack" role="status">
        <div className="row between"><b>CANARY-LOCAL-{String(challenge.id).padStart(3, '0')}</b><Chip tone="info">Synthetic challenge</Chip></div>
        <small>{challenge.skill} · expected response remains hidden until checked</small>
        <code>{challenge.question}</code>
        <label className="field">Test response<input value={response} onChange={event => setResponse(event.target.value)} placeholder={challenge.skill.startsWith('linear') ? 'Example format: x=4' : 'Example format: 2, 5'} /></label>
        <div className="row control-actions"><button className="btn" onClick={submit} disabled={!response.trim() || Boolean(result)}>Check local response</button>
          {result && <Chip tone={result === 'QUALIFIED' ? 'info' : 'bad'}>{result}</Chip>}</div>
        {result && <Facts items={[
          ['Expected answer', challenge.expected.map(value => `x=${value}`).join(', ')],
          ['Submitted response', response],
          ['Outcome', result],
          ['Reputation update', 'None'],
        ]} />}
      </div>}
      <h3>Qualification rules and limitations</h3>
      <ul className="lines">{[
        'Each challenge is generated locally and uses synthetic values.',
        'The expected response is hidden until a response is checked.',
        'The selected skill is the only capability this challenge intends to represent.',
        'The browser comparison is not a trusted qualification decision; production requires an independent backend verifier.',
      ].map(rule => <li key={rule}>{rule}</li>)}</ul>
    </Card>
    <Card><h2>Challenge history</h2><p className="muted">{challenge ? 'Most recent in-memory challenge:' : 'No challenge has been generated in this session.'}</p>
      {challenge && <div className="tile"><div className="row between"><b>CANARY-LOCAL-{String(challenge.id).padStart(3, '0')}</b><Chip tone={result === 'UNQUALIFIED' ? 'bad' : result === 'QUALIFIED' ? 'info' : 'line'}>{result ?? 'AWAITING RESPONSE'}</Chip></div>
        <small>{challenge.skill} · {challenge.question}</small></div>}
      <small>Challenge history resets with this browser session and is not audit-grade evidence.</small></Card>
  </Page>
}
