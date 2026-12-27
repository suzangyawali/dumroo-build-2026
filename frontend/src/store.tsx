/* Local-only simulation store. Replace these actions with API calls in the backend phase. */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  discoverCandidates, initialAgents, initialEvents, initialMessages, initialReputationHistory, initialTask,
  score, type Agent, type AgentMessage, type AttackName, type AttackReport, type AuditEvent,
  type DiscoveryCandidate, type ReputationEvent, type Task, type TaskStatus,
} from './data'

const FLOW: TaskStatus[] = ['CREATED', 'DISCOVERING', 'ASSIGNED', 'RUNNING', 'VERIFYING', 'AWAITING_APPROVAL']
const NEXT: Partial<Record<TaskStatus, TaskStatus>> = Object.fromEntries(FLOW.slice(0, -1).map((state, index) => [state, FLOW[index + 1]]))
const STAGE_DELAY = 1800
export const isActive = (task: Task) => !['COMPLETED', 'CANCELLED', 'FAILED'].includes(task.status)

function makeWorksheet(count: number, taskId: string, types: string[]) {
  const taskNumber = Number(taskId.slice(-3)) || 1
  const entries = Array.from({ length: count }, (_, index) => {
    if (types[index % types.length]?.toLowerCase() === 'quadratic') {
      const firstRoot = 1 + (taskNumber + index) % 8
      const secondRoot = 1 + (taskNumber + index * 2 + 3) % 8
      const roots = [firstRoot, secondRoot].sort((a, b) => a - b)
      return {
        question: `x^2 - ${firstRoot + secondRoot}*x + ${firstRoot * secondRoot} = 0`,
        answer: `x=${roots[0]}, x=${roots[1]}`,
      }
    }
    const coefficient = 2 + index % 5
    const answer = 1 + (taskNumber + index) % 9
    const constant = 1 + (index * 3) % 11
    const total = coefficient * answer + constant
    return { question: `${coefficient}*x + ${constant} = ${total}`, answer: `x=${answer}` }
  })
  return { questions: entries.map(entry => entry.question), answerKey: entries.map(entry => entry.answer) }
}

function solveWorksheet(questions: string[]) {
  return questions.map(question => {
    const linear = question.match(/^(-?\d+)\*x \+ (\d+) = (-?\d+)$/)
    if (linear) {
      const [, coefficient, constant, total] = linear
      const answer = (Number(total) - Number(constant)) / Number(coefficient)
      return Number.isInteger(answer) ? `x=${answer}` : ''
    }
    const quadratic = question.match(/^x\^2 - (\d+)\*x \+ (\d+) = 0$/)
    if (quadratic) {
      const sum = Number(quadratic[1])
      const product = Number(quadratic[2])
      const discriminant = sum * sum - 4 * product
      const root = Math.sqrt(discriminant)
      const first = (sum - root) / 2
      const second = (sum + root) / 2
      if (Number.isInteger(first) && Number.isInteger(second)) return `x=${first}, x=${second}`
    }
    return ''
  })
}

function useStoreValue() {
  const [task, setTask] = useState<Task>(initialTask)
  const [agents, setAgents] = useState<Agent[]>(initialAgents)
  const [events, setEvents] = useState<AuditEvent[]>(initialEvents)
  const [messages, setMessages] = useState<AgentMessage[]>(initialMessages)
  const [reputationEvents, setReputationEvents] = useState<ReputationEvent[]>(initialReputationHistory)
  const [discovery, setDiscovery] = useState<DiscoveryCandidate[]>(() => discoverCandidates(initialAgents))
  const [attackReports, setAttackReports] = useState<AttackReport[]>([])
  const [completed, setCompleted] = useState(0)
  const [auto, setAuto] = useState(false)
  const [toast, setToast] = useState('')
  const sequence = useRef(100)

  const nextId = (prefix: string) => `${prefix}-${Date.now()}-${++sequence.current}`
  const timestamp = () => new Date().toISOString()
  const appendEvent = (input: Omit<AuditEvent, 'id' | 'time'>) => {
    const id = nextId('EVT')
    setEvents(previous => [...previous, { ...input, id, time: timestamp() }])
    return id
  }
  const appendMessage = (input: Omit<AgentMessage, 'id' | 'time'>) =>
    setMessages(previous => [...previous, { ...input, id: nextId('MSG'), time: timestamp() }])

  const applyReputation = (agentId: string, taskId: string, outcome: 'PASS' | 'FAIL', reason: string, receiptId: string) => {
    const agent = agents.find(candidate => candidate.id === agentId)
    if (!agent) return { applied: false, before: 0, after: 0 }
    const before = score(agent.passes, agent.fails)
    if (reputationEvents.some(event => event.taskId === taskId && event.agentId === agentId && event.skill === agent.skill)) {
      appendEvent({
        taskId, actor: 'REPUTATION SIMULATOR', label: 'Duplicate score evidence rejected',
        type: 'REPUTATION_DUPLICATE_REJECTED', status: 'REJECTED', reason: 'DUPLICATE_REPUTATION_EVIDENCE',
        details: `The task/agent/skill key was already processed; ${receiptId} caused no score change.`,
      })
      return { applied: false, before, after: before }
    }
    const passes = agent.passes + Number(outcome === 'PASS')
    const fails = agent.fails + Number(outcome === 'FAIL')
    const after = score(passes, fails)
    const auditEventId = appendEvent({
      taskId, actor: 'REPUTATION SIMULATOR', label: `${agentId} ${outcome.toLowerCase()} evidence processed`,
      type: 'REPUTATION_EVENT', status: 'SIMULATED', reason: outcome === 'PASS' ? 'VERIFIED_PASS' : 'VERIFIED_FAILURE',
      details: `${receiptId} · ${agent.skill} · ${before.toFixed(3)} → ${after.toFixed(3)}.`,
    })
    const entry: ReputationEvent = {
      id: nextId('RPE'), taskId, receiptId, agentId, skill: agent.skill, outcome,
      before, after, reason, time: timestamp(), auditEventId,
    }
    setAgents(previous => previous.map(current => current.id === agentId
      ? { ...current, passes, fails, verifiedTasks: [...new Set([...current.verifiedTasks, taskId])] }
      : current))
    setReputationEvents(previous => [entry, ...previous])
    return { applied: true, before, after }
  }

  const beginTask = (input: Pick<Task, 'topic' | 'difficulty' | 'count' | 'types'>) => {
    const id = `TASK-${String(Number(task.id.slice(5)) + 1).padStart(3, '0')}`
    const nextTask: Task = {
      ...input, id, title: `${input.topic.replace(/\b\w/g, char => char.toUpperCase())} worksheet`,
      status: 'CREATED', paused: false, cancellationEnforced: false,
      assignments: { planner: 'Planner-001', writer: '', solver: '' },
      questions: [], answerKey: [], solverAnswers: [],
    }
    setTask(nextTask)
    setDiscovery(discoverCandidates(agents))
    setAuto(true)
    appendEvent({ taskId: id, actor: 'TEACHER-001', label: 'Task created', type: 'TASK_CREATED', status: 'SIMULATED', details: 'Created in local browser state; no backend or agent was contacted.' })
    setToast(`${id} started in the local simulation`)
    return true
  }

  useEffect(() => {
    if (!auto || task.paused || !isActive(task)) return
    const next = NEXT[task.status]
    if (!next) return
    const timer = setTimeout(() => {
      if (task.paused || !isActive(task)) return
      const currentTask = task
      const assignments = next === 'ASSIGNED'
        ? {
          ...task.assignments,
          writer: discovery.find(candidate => candidate.role === 'Writer' && candidate.decision === 'Selected automatically')?.agentId ?? '',
          solver: discovery.find(candidate => candidate.role === 'Solver' && candidate.decision === 'Selected automatically')?.agentId ?? '',
        }
        : task.assignments
      const worksheet = next === 'RUNNING' ? makeWorksheet(task.count, task.id, task.types) : undefined
      const solverAnswers = next === 'VERIFYING' ? solveWorksheet(task.questions) : undefined
      const verification = next === 'AWAITING_APPROVAL'
        ? task.solverAnswers.length === task.answerKey.length && task.answerKey.every((answer, index) => answer === task.solverAnswers[index]) ? 'PASS' as const : 'FAIL' as const
        : undefined
      setTask(current => current.id === task.id && current.status === task.status && !current.paused && isActive(current)
        ? { ...current, status: verification === 'FAIL' ? 'FAILED' : next, assignments, ...(worksheet ?? {}), ...(solverAnswers ? { solverAnswers } : {}), ...(verification ? { verification } : {}) }
        : current)
      if (next === 'ASSIGNED') {
        appendMessage({ taskId: task.id, from: task.assignments.planner, to: assignments.writer || 'ORCHESTRATOR', nonce: nextId('NONCE'), status: assignments.writer ? 'ACCEPTED' : 'REJECTED', summary: 'Planner issued Writer assignment', details: assignments.writer ? 'Automatic discovery selected the highest-ranked eligible Writer; a task-scoped grant is recorded in this simulation.' : 'No eligible Writer candidate was discovered.' })
        appendMessage({ taskId: task.id, from: task.assignments.planner, to: assignments.solver || 'ORCHESTRATOR', nonce: nextId('NONCE'), status: assignments.solver ? 'ACCEPTED' : 'REJECTED', summary: 'Planner issued Solver assignment', details: assignments.solver ? 'Automatic discovery selected the highest-ranked eligible Solver; question-only access is recorded in this simulation.' : 'No eligible Solver candidate was discovered.' })
        appendEvent({ taskId: task.id, actor: task.assignments.planner, label: 'Automatic discovery completed', type: 'DISCOVERY_COMPLETED', status: 'SIMULATED', details: `Selected ${assignments.writer || 'no Writer'} and ${assignments.solver || 'no Solver'} from capability and permission filters.` })
        appendEvent({ taskId: task.id, actor: 'ORCHESTRATOR SIMULATOR', label: 'Least-privilege task grants issued', type: 'GRANTS_ISSUED', status: 'SIMULATED', details: 'Writer: submit questions. Solver: read questions and submit a solution; answer key excluded.' })
      }
      if (next === 'RUNNING') {
        appendMessage({ taskId: task.id, from: assignments.writer || 'WRITER-001', to: 'BROKER', nonce: nextId('NONCE'), status: 'ACCEPTED', summary: 'Writer submitted structured questions', details: `${worksheet?.questions.length ?? 0} questions generated locally; answer key retained in local simulation state.` })
        appendMessage({ taskId: task.id, from: 'BROKER', to: assignments.solver || 'SOLVER-001', nonce: nextId('NONCE'), status: 'ACCEPTED', summary: 'Question-only payload routed to Solver', details: 'Only questions were sent in the simulated Solver message; answer-key values were not included.' })
        appendEvent({ taskId: task.id, actor: assignments.writer || 'WRITER-001', label: 'Questions submitted and routed', type: 'QUESTION_PAYLOAD_ROUTED', status: 'SIMULATED', details: 'Local simulation generated worksheet questions and routed a question-only payload; no external agent executed.' })
      }
      if (next === 'VERIFYING') {
        appendMessage({ taskId: task.id, from: assignments.solver || 'SOLVER-001', to: 'AUDITOR', nonce: nextId('NONCE'), status: 'ACCEPTED', summary: 'Solver submitted answers', details: `${solverAnswers?.length ?? 0} answers independently calculated from the question payload in this local simulation.` })
        appendEvent({ taskId: task.id, actor: assignments.solver || 'SOLVER-001', label: 'Solution submitted', type: 'SOLUTION_SUBMITTED', status: 'SIMULATED' })
        appendEvent({ taskId: task.id, actor: 'AUDITOR SIMULATOR', label: 'Local answer comparison started', type: 'AUDIT_STARTED', status: 'SIMULATED', details: 'The browser compares locally generated answers with the local answer key; it does not execute Pydantic or SymPy.' })
      }
      if (next === 'AWAITING_APPROVAL') {
        const writer = assignments.writer || 'WRITER-001'
        const solver = assignments.solver || 'SOLVER-001'
        const writerReceipt = `REC-${currentTask.id}-${writer}`
        const solverReceipt = `REC-${currentTask.id}-${solver}`
        const solverOutcome = verification === 'PASS' ? 'PASS' : 'FAIL'
        appendEvent({ taskId: currentTask.id, actor: 'AUDITOR SIMULATOR', label: solverOutcome === 'PASS' ? 'Local comparison passed; release awaits human approval' : 'Local comparison failed; task stopped', type: solverOutcome === 'PASS' ? 'AUDIT_PASSED' : 'AUDIT_FAILED', status: 'SIMULATED', reason: solverOutcome === 'PASS' ? 'SAMPLE_MATCH' : 'SOLVER_ANSWER_MISMATCH', details: `Compared ${currentTask.solverAnswers.length} locally calculated answers with the local key; this is not a real signed receipt or independent verification.` })
        applyReputation(writer, currentTask.id, 'PASS', 'Generated question structure passed the local output checks.', writerReceipt)
        applyReputation(solver, currentTask.id, solverOutcome, solverOutcome === 'PASS' ? 'Local answer comparison matched the generated answer key.' : 'Local answer comparison did not match the generated answer key.', solverReceipt)
        setAuto(false)
      }
    }, STAGE_DELAY)
    return () => clearTimeout(timer)
  }, [auto, task, discovery])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(''), 3500)
    return () => clearTimeout(timer)
  }, [toast])

  return {
    task, agents, events, messages, reputationEvents, discovery, attackReports, completed, toast, setToast,
    /** POST /tasks */
    createTask(input: Pick<Task, 'topic' | 'difficulty' | 'count' | 'types'>) {
      if (isActive(task) && !(task.status === 'CREATED' && !auto)) { setToast(`Finish or cancel ${task.id} before creating another task.`); return false }
      return beginTask(input)
    },
    /** Start/restart the clearly labeled local-only workflow simulation. */
    startDemo() {
      if (task.status === 'CREATED' && !auto) {
        setAuto(true)
        appendEvent({ taskId: task.id, actor: 'TEACHER-001', label: 'Local collaboration simulation started', type: 'TASK_STARTED', status: 'SIMULATED', details: 'Planner, Writer, Solver, and Auditor stages run as browser-side synthetic behavior.' })
        setToast(`${task.id} started in the local simulation`)
        return true
      }
      if (isActive(task)) {
        setToast(`Finish or cancel ${task.id} before starting another task.`)
        return false
      }
      return beginTask({ topic: task.topic, difficulty: task.difficulty, count: task.count, types: task.types })
    },
    /** Pause/resume is UI-only; no backend endpoint exists in this frontend phase. */
    togglePause() {
      if (!isActive(task)) return
      setAuto(true)
      setTask(current => ({ ...current, paused: !current.paused }))
      const paused = !task.paused
      appendEvent({ taskId: task.id, actor: 'TEACHER-001', label: paused ? 'Local simulation paused' : 'Local simulation resumed', type: paused ? 'TASK_PAUSED' : 'TASK_RESUMED', status: 'SIMULATED' })
      setToast(paused ? 'Local simulation paused' : 'Local simulation resumed')
    },
    /** Local state rejects every subsequent step and records the late-result example. */
    cancel() {
      if (!isActive(task)) return
      setAuto(false)
      setTask(current => ({ ...current, status: 'CANCELLED', paused: false, cancellationEnforced: true }))
      appendEvent({ taskId: task.id, actor: 'TEACHER-001', label: 'Task cancellation requested', type: 'TASK_CANCELLED', status: 'SIMULATED' })
      appendEvent({ taskId: task.id, actor: 'BROKER SIMULATOR', label: 'Cancellation enforced for later local actions', type: 'CANCELLATION_ENFORCED', status: 'SIMULATED', details: 'Local simulation blocks every later workflow transition.' })
      appendEvent({ taskId: task.id, actor: task.assignments.solver || 'SOLVER-001', label: 'Late result rejected after cancellation', type: 'LATE_RESULT_REJECTED', status: 'REJECTED', reason: 'TASK_CANCELLED', details: 'Demonstration record only; no external request was running.' })
      appendMessage({ taskId: task.id, from: task.assignments.solver || 'SOLVER-001', to: 'BROKER', nonce: nextId('NONCE'), status: 'REJECTED', summary: 'Late result rejected after cancellation', details: 'TASK_CANCELLED · this local simulation records and blocks the late result.' })
      setToast(`${task.id} cancelled in the local simulation; later actions are blocked`)
    },
    /** Human approval changes only the local release state; it cannot change verification. */
    approve() {
      if (task.status !== 'AWAITING_APPROVAL' || task.verification !== 'PASS') {
        setToast('Release is unavailable until the simulated audit passes.')
        return
      }
      setTask(current => ({ ...current, status: 'COMPLETED' }))
      setCompleted(count => count + 1)
      appendEvent({ taskId: task.id, actor: 'TEACHER-001', label: 'Worksheet release approved', type: 'RELEASE_APPROVED', status: 'SIMULATED' })
      setToast('Worksheet release approved in the local simulation')
    },
    /** POST /agents/register */
    register(agent: Pick<Agent, 'id' | 'name' | 'owner' | 'capabilities'>) {
      if (agents.some(current => current.id.toLowerCase() === agent.id.toLowerCase())) return false
      setAgents(previous => [...previous, {
        ...agent, keyId: `pending-${agent.id.toLowerCase()}-public`, keyStatus: 'Pending',
        availability: 'Awaiting proof', permissions: [], skill: agent.capabilities[0],
        passes: 0, fails: 0, verifiedTasks: [],
      }])
      appendEvent({ taskId: task.id, actor: agent.owner, label: `Synthetic agent ${agent.id} registered`, type: 'AGENT_REGISTERED', status: 'SIMULATED', details: 'A frontend-only profile was created; key proof is not implemented.' })
      setToast(`${agent.id} added as a synthetic profile; key proof is not implemented`)
      return true
    },
    /** A local deterministic report; it never calls an attack endpoint or claims live enforcement. */
    runAttack(name: AttackName) {
      const solver = agents.find(agent => agent.id === 'SOLVER-001')!
      const writer = agents.find(agent => agent.id === 'WRITER-001')!
      const time = timestamp()
      const id = nextId('ATTACK')
      let report: AttackReport
      if (name === 'Impersonation') {
        const eventId = appendEvent({ taskId: 'TASK-SEC-IMPERSONATION', actor: 'ATTACKER-TEST-01', label: 'Forged identity rejected by local signature scenario', type: 'IMPERSONATION_TEST', status: 'SIMULATED', reason: 'INVALID_SIGNATURE', details: 'Copied WRITER-001 public profile; synthetic attacker key does not match the registered public key.' })
        report = {
          id, name, attacker: 'ATTACKER-TEST-01', target: writer.id, taskId: 'TASK-SEC-IMPERSONATION',
          attempted: 'Copy WRITER-001 identity and submit a signed task message with a different key.',
          execution: 'Local scenario compares the test signer identity with the synthetic registered key ID; no cryptographic signature is verified in this frontend.',
          outcome: 'BLOCKED', reasonCode: 'INVALID_SIGNATURE', response: 'The simulated broker rejects routing; no task action is recorded.',
          reputationImpact: 'No reputation event; WRITER-001 score is unchanged.',
          scoreBefore: score(writer.passes, writer.fails), scoreAfter: score(writer.passes, writer.fails),
          auditEventId: eventId, limitation: 'This UI simulation does not perform Ed25519 verification or protect a real task.', time,
        }
      } else if (name === 'Fake reviews') {
        const eventId = appendEvent({ taskId: 'TASK-SEC-REVIEWS', actor: 'REVIEWER-SYNTH-01 / REVIEWER-SYNTH-02', label: 'Same-owner review attempts are non-qualifying', type: 'FAKE_REVIEW_TEST', status: 'SIMULATED', reason: 'REVIEW_NOT_ELIGIBLE', details: 'Unlinked positive review attempts are rejected as reputation evidence; numeric score remains unchanged.' })
        report = {
          id, name, attacker: 'REVIEWER-SYNTH-01 / REVIEWER-SYNTH-02', target: writer.id, taskId: 'TASK-SEC-REVIEWS',
          attempted: 'Submit unlinked positive reviews from two synthetic agents sharing an owner.',
          execution: 'Local eligibility scenario checks receipt linkage and same-owner relationship; no review API is called.',
          outcome: 'PARTIALLY_MITIGATED', reasonCode: 'REVIEW_NOT_ELIGIBLE', response: 'Both test reviews are rejected as score evidence; no numeric reputation change occurs.',
          reputationImpact: 'No reputation event; WRITER-001 score is unchanged.',
          scoreBefore: score(writer.passes, writer.fails), scoreAfter: score(writer.passes, writer.fails),
          auditEventId: eventId, limitation: 'Same-owner filtering does not prevent collusion among fabricated independent owner accounts; that case is not tested here.', time,
        }
      } else {
        const receiptId = 'REC-TASK-SEC-BAD-WORK-SOLVER-001'
        const before = score(solver.passes, solver.fails)
        const processing = applyReputation(solver.id, 'TASK-SEC-BAD-WORK', 'FAIL', 'Synthetic bad-work scenario: submitted x=6 for 2*x + 3 = 11; sample ground truth is x=4.', receiptId)
        const after = processing.after
        const eventId = appendEvent({ taskId: 'TASK-SEC-BAD-WORK', actor: solver.id, label: 'Incorrect answer detected in local verification scenario', type: 'BAD_WORK_TEST', status: 'SIMULATED', reason: 'VERIFICATION_FAILED', details: `2*x + 3 = 11 · test answer x=6 · sample ground truth x=4 · ${processing.applied ? `${before.toFixed(3)} → ${after.toFixed(3)} score update` : `duplicate score evidence rejected; score remains ${after.toFixed(3)}`} · receipt ${receiptId}.` })
        report = {
          id, name, attacker: solver.id, target: solver.id, taskId: 'TASK-SEC-BAD-WORK',
          attempted: 'Submit x=6 for 2*x + 3 = 11 and claim the answer is correct.',
          execution: 'Local scenario compares the supplied sample answer with the stated sample ground truth; no Pydantic or SymPy execution occurs.',
          outcome: 'DETECTED', reasonCode: processing.applied ? 'VERIFICATION_FAILED' : 'DUPLICATE_REPUTATION_EVIDENCE', response: processing.applied ? 'The answer is marked incorrect and a simulated skill-failure receipt is recorded.' : 'The repeated incorrect answer is detected; duplicate task/agent/skill evidence is rejected.',
          reputationImpact: processing.applied ? `${solver.skill} changes ${before.toFixed(3)} → ${after.toFixed(3)} in local state.` : `No additional change; duplicate evidence leaves ${solver.skill} at ${after.toFixed(3)}.`,
          scoreBefore: before, scoreAfter: after, receiptId, auditEventId: eventId,
          limitation: 'This UI uses a fixed sample comparison; it is not a real independent verifier or signed receipt.', time,
        }
      }
      setAttackReports(previous => [report, ...previous])
      setToast(`${name}: ${report.outcome} · simulated locally`)
      return report
    },
  }
}

const Ctx = createContext<ReturnType<typeof useStoreValue> | null>(null)
export const useStore = () => useContext(Ctx)!
export function StoreProvider({ children }: { children: ReactNode }) {
  return <Ctx.Provider value={useStoreValue()}>{children}</Ctx.Provider>
}
