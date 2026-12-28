import type { Agent, Task, TaskStatus } from './data'

const ORDER: TaskStatus[] = ['CREATED', 'DISCOVERING', 'ASSIGNED', 'RUNNING', 'VERIFYING', 'AWAITING_APPROVAL', 'COMPLETED']
const PROGRESS: Record<TaskStatus, [number, string]> = {
  CREATED: [5, 'Task created'],
  DISCOVERING: [15, 'Planning & discovering partners'],
  ASSIGNED: [30, 'Scoped grants issued'],
  RUNNING: [67, 'Solver computing solution'],
  VERIFYING: [80, 'SymPy Auditor verifying'],
  AWAITING_APPROVAL: [92, 'Verified · awaiting human approval'],
  COMPLETED: [100, 'Approved & released'],
  CANCELLED: [0, 'Cancelled by operator'],
  FAILED: [100, 'Stopped · verification failed'],
}
export const progress = (s: TaskStatus) => ({ percent: PROGRESS[s][0], label: PROGRESS[s][1] })
export const statusLabel = (t: Task) => t.paused ? 'PAUSED' : t.status.replace('_', ' ')

function furthestStatus(t: Task): TaskStatus {
  if (t.status !== 'FAILED' && t.status !== 'CANCELLED') return t.status
  if (t.solverAnswers.length > 0 || t.verification === 'FAIL' || t.verification === 'PASS') return 'VERIFYING'
  if (t.questions.length > 0) return 'RUNNING'
  if (t.assignments.writer && t.assignments.solver) return 'ASSIGNED'
  if (t.plan) return 'DISCOVERING'
  return 'CREATED'
}

export const reached = (t: Task, s: TaskStatus) => ORDER.indexOf(furthestStatus(t)) >= ORDER.indexOf(s)

export function stages(t: Task, agents: Agent[] = []) {
  const byId = new Map(agents.map(agent => [agent.id, agent]))
  const state = (done: TaskStatus, active: TaskStatus) =>
    t.status === 'CANCELLED' ? (reached(t, done) ? 'Complete' : 'Stopped')
      : t.status === 'FAILED' ? (done === 'AWAITING_APPROVAL' ? 'Verification failed' : reached(t, done) ? 'Complete' : 'Stopped')
        : reached(t, done) ? 'Complete' : reached(t, active) ? (t.paused ? 'Paused' : 'Running') : 'Waiting'

  const plannerId = t.assignments.planner || 'Planner-001'
  const writerId = t.assignments.writer
  const solverId = t.assignments.solver

  const plannerAgent = byId.get(plannerId)
  const writerAgent = writerId ? byId.get(writerId) : undefined
  const solverAgent = solverId ? byId.get(solverId) : undefined

  return [
    {
      role: 'Planner',
      name: plannerAgent?.name ?? 'Task Planner',
      id: plannerId,
      skill: plannerAgent?.skill ?? 'planning',
      state: state('ASSIGNED', 'DISCOVERING'),
    },
    {
      role: 'Writer',
      name: writerAgent?.name ?? (writerId || 'Task Author'),
      id: writerId || 'Awaiting discovery',
      skill: writerAgent?.skill ?? 'question_generation',
      state: state('RUNNING', 'ASSIGNED'),
    },
    {
      role: 'Solver',
      name: solverAgent?.name ?? (solverId || 'Problem Solver'),
      id: solverId || 'Awaiting discovery',
      skill: solverAgent?.skill ?? 'algebra_solving',
      state: state('AWAITING_APPROVAL', 'RUNNING'),
    },
  ].map(s => ({ ...s, live: s.state === 'Running' }))
}
