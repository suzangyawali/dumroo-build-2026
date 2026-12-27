/* Browser-only synthetic records. These fixtures are not backend evidence. */
export type TaskStatus = 'CREATED' | 'DISCOVERING' | 'ASSIGNED' | 'RUNNING' | 'VERIFYING' | 'AWAITING_APPROVAL' | 'COMPLETED' | 'FAILED' | 'CANCELLED'
export type DiscoveryRole = 'Writer' | 'Solver'

export interface VerificationResult {
  index: number
  question: string
  submitted: string
  recomputed: string
  normalizedSubmitted: number[] | null
  normalizedExpected: number[] | null
  status: 'PASS' | 'FAIL'
  reason: string | null
  answerKey?: string
  writerStatus?: 'PASS' | 'FAIL'
  writerReason?: string | null
}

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
  verificationResults?: VerificationResult[]
  verificationRecomputed?: boolean
  verification?: 'PASS' | 'FAIL' | 'INCONCLUSIVE'
  plan?: { title: string; summary: string; steps: string[] } | null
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
  score: number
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
  reputationImpact?: string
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

export interface AgentReview {
  review_id: string
  reviewer_agent_id: string
  target_agent_id: string
  task_id: string
  receipt_id?: string | null
  text: string
  status: 'RECORDED' | 'REJECTED'
  reason: string
  created_at: string
}

export interface AuditorKeyInfo {
  key_id: string
  public_key: string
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
