import type { Task, TaskStatus } from './data'

const ORDER: TaskStatus[] = ['CREATED', 'DISCOVERING', 'ASSIGNED', 'RUNNING', 'VERIFYING', 'AWAITING_APPROVAL', 'COMPLETED']
const PROGRESS: Record<TaskStatus, [number, string]> = {
  CREATED: [5, 'Task created'], DISCOVERING: [15, 'Discovering partners'], ASSIGNED: [30, 'Grants issued'],
  RUNNING: [67, 'Progress at Solver submission'], VERIFYING: [80, 'Auditor verifying'],
  AWAITING_APPROVAL: [92, 'Waiting for teacher approval'], COMPLETED: [100, 'Released'],
  CANCELLED: [0, 'Cancelled'], FAILED: [92, 'Verification failed'],
}
export const progress = (s: TaskStatus) => ({ percent: PROGRESS[s][0], label: PROGRESS[s][1] })
export const statusLabel = (t: Task) => t.paused ? 'PAUSED' : t.status.replace('_', ' ')
export const reached = (t: Task, s: TaskStatus) => ORDER.indexOf(t.status) >= ORDER.indexOf(s)

export function stages(t: Task) {
  const state = (done: TaskStatus, active: TaskStatus) =>
    t.status === 'CANCELLED' ? 'Stopped'
      : t.status === 'FAILED' ? done === 'AWAITING_APPROVAL' ? 'Verification failed' : 'Complete'
        : reached(t, done) ? 'Complete' : reached(t, active) ? (t.paused ? 'Paused' : 'Running') : 'Waiting'
  return [
    { role: 'Planner', name: 'Task Planner', id: t.assignments.planner, skill: 'task planning', state: state('ASSIGNED', 'DISCOVERING') },
    { role: 'Writer', name: 'Algebra Writer', id: t.assignments.writer || 'Awaiting discovery', skill: 'question generation', state: state('RUNNING', 'ASSIGNED') },
    { role: 'Solver', name: 'Algebra Solver', id: t.assignments.solver || 'Awaiting discovery', skill: 'algebra solving', state: state('AWAITING_APPROVAL', 'RUNNING') },
  ].map(s => ({ ...s, live: s.state === 'Running' }))
}
