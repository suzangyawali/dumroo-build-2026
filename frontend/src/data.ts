/* Browser-only synthetic records. These fixtures are not backend evidence. */
export type TaskStatus = 'CREATED' | 'DISCOVERING' | 'ASSIGNED' | 'RUNNING' | 'VERIFYING' | 'AWAITING_APPROVAL' | 'COMPLETED' | 'FAILED' | 'CANCELLED'
export type DiscoveryRole = 'Writer' | 'Solver'

export interface Task {
  id: string
  title: string
  status: TaskStatus
  paused: boolean
  cancellationEnforced: boolean
  topic: string
  difficulty: string
  count: number
  types: string[]
  assignments: { planner: string; writer: string; solver: string }
  questions: string[]
  answerKey: string[]
  solverAnswers: string[]
  verification?: 'PASS' | 'FAIL' | 'INCONCLUSIVE'
}

export interface Agent {
  id: string
  name: string
  owner: string
  keyId: string
  keyStatus: 'Active' | 'Pending' | 'Revoked'
  availability: 'Available' | 'Busy' | 'Unavailable' | 'Awaiting proof'
  capabilities: string[]
  permissions: string[]
  skill: string
  passes: number
  fails: number
  verifiedTasks: string[]
}

export interface DiscoveryCandidate {
  role: DiscoveryRole
  agentId: string
  capabilityFit: number
  skillReputation: number
  availabilityScore: number
  matchScore: number
  decision: 'Selected automatically' | 'Eligible alternative' | 'Filtered out'
  reason: string
}

export interface AuditEvent {
  id: string
  time: string
  taskId: string
  actor: string
  label: string
  type: string
  status: string
  reason?: string
  details?: string
}

export interface AgentMessage {
  id: string
  taskId: string
  from: string
  to: string
  nonce: string
  status: 'ACCEPTED' | 'REJECTED'
  summary: string
  details: string
  time: string
}

export interface ReputationEvent {
  id: string
  taskId: string
  receiptId: string
  agentId: string
  skill: string
  outcome: 'PASS' | 'FAIL'
  before: number
  after: number
  reason: string
  time: string
  auditEventId?: string
}

export type AttackName = 'Impersonation' | 'Fake reviews' | 'Bad work'
export type AttackOutcome = 'BLOCKED' | 'PARTIALLY_MITIGATED' | 'DETECTED' | 'FAILED'

export interface AttackReport {
  id: string
  name: AttackName
  attacker: string
  target: string
  taskId: string
  attempted: string
  execution: string
  outcome: AttackOutcome
  reasonCode: string
  response: string
  reputationImpact: string
  scoreBefore: number
  scoreAfter: number
  receiptId?: string
  auditEventId: string
  limitation: string
  time: string
}

export const score = (p: number, f: number) => Number(((p + 1) / (p + 2 * f + 2)).toFixed(3))

export const initialTask: Task = {
  id: 'TASK-024',
  title: 'Algebra practice worksheet',
  status: 'CREATED',
  paused: false,
  cancellationEnforced: false,
  topic: 'linear equations',
  difficulty: 'Beginner',
  count: 5,
  types: ['Linear', 'Quadratic'],
  assignments: { planner: 'Planner-001', writer: '', solver: '' },
  questions: [],
  answerKey: [],
  solverAnswers: [],
}

export const initialAgents: Agent[] = [
  { id: 'Planner-001', name: 'Task Planner', owner: 'OWNER-001', keyId: 'key-planner-v1', keyStatus: 'Active', availability: 'Available', capabilities: ['task_planning', 'agent_discovery'], permissions: ['read_task', 'discover_agents'], skill: 'planning', passes: 0, fails: 0, verifiedTasks: [] },
  { id: 'WRITER-001', name: 'Algebra Writer', owner: 'OWNER-002', keyId: 'writer-key-v1', keyStatus: 'Active', availability: 'Available', capabilities: ['algebra', 'question_generation'], permissions: ['read_assigned_task', 'submit_questions'], skill: 'question_generation', passes: 0, fails: 0, verifiedTasks: [] },
  { id: 'SOLVER-001', name: 'Algebra Solver', owner: 'OWNER-003', keyId: 'solver-key-v1', keyStatus: 'Active', availability: 'Available', capabilities: ['algebra_solving', 'linear', 'quadratic'], permissions: ['read_assigned_questions', 'submit_solution'], skill: 'algebra_solving', passes: 0, fails: 0, verifiedTasks: [] },
  { id: 'WRITER-002', name: 'Algebra Writer B', owner: 'OWNER-004', keyId: 'writer-key-v2', keyStatus: 'Active', availability: 'Available', capabilities: ['algebra', 'question_generation'], permissions: ['read_assigned_task', 'submit_questions'], skill: 'question_generation', passes: 0, fails: 0, verifiedTasks: [] },
  { id: 'SOLVER-002', name: 'Algebra Solver B', owner: 'OWNER-005', keyId: 'solver-key-v2', keyStatus: 'Active', availability: 'Available', capabilities: ['algebra_solving', 'linear', 'quadratic'], permissions: ['read_assigned_questions', 'submit_solution'], skill: 'algebra_solving', passes: 0, fails: 0, verifiedTasks: [] },
  { id: 'RESEARCH-001', name: 'Research Agent', owner: 'OWNER-006', keyId: 'research-key-v1', keyStatus: 'Active', availability: 'Busy', capabilities: ['web_research', 'summarization'], permissions: ['read_assigned_task', 'submit_summary'], skill: 'research', passes: 0, fails: 0, verifiedTasks: [] },
]

const DISCOVERY_REQUIREMENTS: Record<DiscoveryRole, { capabilities: string[]; permissions: string[] }> = {
  Writer: { capabilities: ['algebra', 'question_generation'], permissions: ['read_assigned_task', 'submit_questions'] },
  Solver: { capabilities: ['algebra_solving', 'linear', 'quadratic'], permissions: ['read_assigned_questions', 'submit_solution'] },
}

export function discoverCandidates(agents: Agent[]): DiscoveryCandidate[] {
  return (['Writer', 'Solver'] as const).flatMap(role => {
    const required = DISCOVERY_REQUIREMENTS[role]
    const candidates = agents
      .filter(agent => agent.id !== 'Planner-001')
      .map(agent => {
        const matched = required.capabilities.filter(capability => agent.capabilities.includes(capability)).length
        const capabilityFit = matched / required.capabilities.length
        const skillReputation = score(agent.passes, agent.fails)
        const availabilityScore = agent.availability === 'Available' ? 1 : 0
        const eligible = matched === required.capabilities.length
          && required.permissions.every(permission => agent.permissions.includes(permission))
          && agent.keyStatus === 'Active'
          && availabilityScore === 1
        const reason = agent.keyStatus !== 'Active'
          ? 'Filtered: public key is not active.'
          : matched < required.capabilities.length
            ? `Filtered: missing ${required.capabilities.filter(capability => !agent.capabilities.includes(capability)).join(', ')}.`
            : !required.permissions.every(permission => agent.permissions.includes(permission))
              ? 'Filtered: task permissions do not meet the least-privilege requirements.'
              : !availabilityScore
                ? `Filtered: agent is ${agent.availability.toLowerCase()}.`
                : 'Eligible: active public key, all required capabilities and scoped permissions.'
        return {
          role, agentId: agent.id, capabilityFit, skillReputation, availabilityScore,
          matchScore: 0.7 * capabilityFit + 0.2 * skillReputation + 0.1 * availabilityScore,
          eligible, reason,
        }
      })
    const selected = candidates.filter(candidate => candidate.eligible).sort((a, b) => b.matchScore - a.matchScore)[0]?.agentId
    return candidates
      .sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.matchScore - a.matchScore)
      .map(({ eligible, ...candidate }) => ({
        ...candidate,
        decision: !eligible ? 'Filtered out' as const : candidate.agentId === selected ? 'Selected automatically' as const : 'Eligible alternative' as const,
        reason: candidate.agentId === selected
          ? `Selected automatically by Planner: met every hard capability and permission filter, had an active key and was available; ranked highest (${candidate.matchScore.toFixed(3)}).`
          : candidate.reason,
      }))
  })
}

export const initialEvents: AuditEvent[] = []
export const initialMessages: AgentMessage[] = []
export const initialReputationHistory: ReputationEvent[] = []
