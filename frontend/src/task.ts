import type { Task, TaskStatus } from './data'

const ORDER: TaskStatus[] = ['CREATED', 'DISCOVERING', 'ASSIGNED', 'RUNNING', 'VERIFYING', 'AWAITING_APPROVAL', 'COMPLETED']
const PROGRESS: Record<TaskStatus, [number, string]> = {
  CREATED: [5, 'Task created'], DISCOVERING: [15, 'Discovering partners'], ASSIGNED: [30, 'Grants issued'],
  RUNNING: [67, 'Progress at Solver submission'], VERIFYING: [80, 'Auditor verifying'],
  AWAITING_APPROVAL: [92, 'Waiting for teacher approval'], COMPLETED: [100, 'Released'],
  CANCELLED: [0, 'Cancelled'], FAILED: [100, 'Workflow stopped · verification failed'],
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

export function stages(t: Task) {
  const state = (done: TaskStatus, active: TaskStatus) =>
    t.status === 'CANCELLED' ? (reached(t, done) ? 'Complete' : 'Stopped')
      : t.status === 'FAILED' ? (done === 'AWAITING_APPROVAL' ? 'Verification failed' : reached(t, done) ? 'Complete' : 'Stopped')
        : reached(t, done) ? 'Complete' : reached(t, active) ? (t.paused ? 'Paused' : 'Running') : 'Waiting'
  return [
    { role: 'Planner', name: 'Task Planner', id: t.assignments.planner || 'Planner-001', skill: 'task planning', state: state('ASSIGNED', 'DISCOVERING') },
    { role: 'Writer', name: 'Algebra Writer', id: t.assignments.writer || 'Awaiting discovery', skill: 'question generation', state: state('RUNNING', 'ASSIGNED') },
    { role: 'Solver', name: 'Algebra Solver', id: t.assignments.solver || 'Awaiting discovery', skill: 'algebra solving', state: state('AWAITING_APPROVAL', 'RUNNING') },
  ].map(s => ({ ...s, live: s.state === 'Running' }))
}
