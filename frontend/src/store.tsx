import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  type Agent, type AgentMessage, type AgentReview, type AttackName, type AttackReport, type AuditEvent,
  type AuditorKeyInfo, type DiscoveryCandidate, type OwnerSummary, type ReputationEvent, type SignedReceipt,
  type Task, type TaskGrant, type TaskStatus,
} from './data'

const API_ROOT = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '')
const API = `${API_ROOT}/api/v1`
const STAGE_DELAY = 1800
type APIStatus = 'disconnected' | 'connecting' | 'connected' | 'error'
type AgentMode = 'mock' | 'groq'
export type TokenKind = 'demo_user' | 'demo_admin'
export type UnifiedSessionInfo = {
  authenticated: boolean
  actor: string
  admin_actor: string
  role: string
  role_label: string
  permissions: string[]
}
export type DemoCredentialsState = {
  loading: boolean
  enabled: boolean
  teacherDemoToken: string | null
  demoAdminToken: string | null
  error: string
}

const emptyTask: Task = {
  id: 'TASK-000',
  issuerId: 'TEACHER-001',
  title: 'No task created',
  status: 'CREATED',
  paused: false,
  cancellationEnforced: false,
  topic: '',
  difficulty: 'Beginner',
  count: 0,
  types: [],
  assignments: { planner: 'Planner-001', writer: '', solver: '' },
  questions: [],
  answerKey: [],
  solverAnswers: [],
  verificationResults: [],
}

const NEXT: Partial<Record<TaskStatus, TaskStatus>> = {
  CREATED: 'DISCOVERING',
  DISCOVERING: 'ASSIGNED',
  ASSIGNED: 'RUNNING',
  RUNNING: 'VERIFYING',
  VERIFYING: 'AWAITING_APPROVAL',
}

async function request<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${API}${path}`, {
      ...init,
      headers: {
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    })
  } catch (error) {
    throw new Error(`Cannot reach the AgentTrust backend. Start it at localhost:8000. ${error instanceof Error ? error.message : ''}`)
  }
  const text = await response.text()
  let payload: unknown
  try {
    payload = text ? JSON.parse(text) : undefined
  } catch {
    throw new Error(`Backend returned invalid JSON (${response.status}).`)
  }
  if (!response.ok) {
    const body = payload as {
      detail?: string
        | { message?: string; code?: string; validation_errors?: Array<{ path?: string; message?: string }> }
        | Array<{ loc?: unknown[]; msg?: string }>
    } | undefined
    const detail = body?.detail
    let message: string | undefined
    if (typeof detail === 'string') {
      message = detail
    } else if (Array.isArray(detail)) {
      const formatted = detail
        .map(item => {
          const field = Array.isArray(item.loc) ? item.loc.slice(1).join('.') : ''
          if (!item.msg) return ''
          return field ? `${field}: ${item.msg}` : item.msg
        })
        .filter(Boolean)
        .join('; ')
      message = formatted || undefined
    } else if (detail) {
      const issues = Array.isArray(detail.validation_errors)
        ? detail.validation_errors
          .map(item => item.path && item.message ? `${item.path}: ${item.message}` : item.message ?? '')
          .filter(Boolean)
          .join('; ')
        : ''
      const base = detail.message ?? detail.code
      message = base && issues ? `${base} (${issues})` : base ?? (issues || undefined)
    }
    throw new Error(message ?? `Backend request failed (${response.status}).`)
  }
  return payload as T
}

export function isActive(task: Task) {
  return task.id !== 'TASK-000' && !['COMPLETED', 'CANCELLED', 'FAILED'].includes(task.status)
}

function useStoreValue() {
  const [task, setTask] = useState<Task>(emptyTask)
  const [agents, setAgents] = useState<Agent[]>([])
  const [owners, setOwners] = useState<OwnerSummary[]>([])
  const [taskReceipts, setTaskReceipts] = useState<SignedReceipt[]>([])
  const [taskAssignments, setTaskAssignments] = useState<TaskGrant[]>([])
  const [events, setEvents] = useState<AuditEvent[]>([])
  const [messages, setMessages] = useState<AgentMessage[]>([])
  const [reputationEvents, setReputationEvents] = useState<ReputationEvent[]>([])
  const [discovery, setDiscovery] = useState<DiscoveryCandidate[]>([])
  const [attackReports, setAttackReports] = useState<AttackReport[]>([])
  const [completed, setCompleted] = useState(0)
  const [agentMode, setAgentMode] = useState<AgentMode>('mock')
  const [auditorKey, setAuditorKey] = useState<AuditorKeyInfo | null>(null)
  const [auto, setAuto] = useState(false)
  const [workflowError, setWorkflowError] = useState('')
  const [toast, setToast] = useState('')
  const [accessToken, setAccessToken] = useState('')
  const [adminToken, setAdminToken] = useState('')
  const [sessionActor, setSessionActor] = useState('')
  const [sessionAdminActor, setSessionAdminActor] = useState('')
  const [sessionRoleLabel, setSessionRoleLabel] = useState('')
  const [sessionPermissions, setSessionPermissions] = useState<string[]>([])
  const [authSubmitting, setAuthSubmitting] = useState(false)
  const [demoCredentials, setDemoCredentials] = useState<DemoCredentialsState>({
    loading: true,
    enabled: false,
    teacherDemoToken: null,
    demoAdminToken: null,
    error: '',
  })
  const [connectSeq, setConnectSeq] = useState(0)
  const [apiStatus, setApiStatus] = useState<APIStatus>('disconnected')
  const [apiError, setApiError] = useState('')
  const timer = useRef<number | undefined>(undefined)

  const loadDemoCredentials = useCallback(async () => {
    setDemoCredentials(prev => ({ ...prev, loading: true, error: '' }))
    try {
      const response = await fetch(`${API}/demo/credentials`, { cache: 'no-store' })
      if (response.status === 404) {
        setDemoCredentials({
          loading: false,
          enabled: false,
          teacherDemoToken: null,
          demoAdminToken: null,
          error: '',
        })
        return
      }
      if (!response.ok) {
        throw new Error(`Could not load demo credentials (${response.status}).`)
      }
      const payload = await response.json() as {
        enabled?: boolean
        teacher_demo_token?: string | null
        demo_admin_token?: string | null
      }
      setDemoCredentials({
        loading: false,
        enabled: Boolean(payload.enabled),
        teacherDemoToken: payload.teacher_demo_token ?? null,
        demoAdminToken: payload.demo_admin_token ?? null,
        error: '',
      })
    } catch (error) {
      setDemoCredentials({
        loading: false,
        enabled: false,
        teacherDemoToken: null,
        demoAdminToken: null,
        error: error instanceof Error ? error.message : 'Unable to reach backend credential endpoint.',
      })
    }
  }, [])

  useEffect(() => {
    if (!accessToken) {
      void loadDemoCredentials()
    }
  }, [accessToken, loadDemoCredentials])

  const refresh = useCallback(async () => {
    if (!accessToken) return
    const data = await request<{
      task: Task; agents: Agent[]; owners?: OwnerSummary[]; taskReceipts?: SignedReceipt[]
      taskAssignments?: TaskGrant[]; events: AuditEvent[]; messages: AgentMessage[]
      reputationEvents: ReputationEvent[]; discovery: DiscoveryCandidate[]
      attackReports: AttackReport[]; completed: number; agentMode: AgentMode
    }>('/dashboard', accessToken)
    setAgentMode(data.agentMode)
    setTask(data.task)
    setAgents(data.agents)
    setOwners(data.owners ?? [])
    setTaskReceipts(data.taskReceipts ?? [])
    setTaskAssignments(data.taskAssignments ?? [])
    setEvents(data.events)
    setMessages(data.messages)
    setReputationEvents(data.reputationEvents)
    setDiscovery(data.discovery)
    setAttackReports(data.attackReports)
    setCompleted(data.completed)
    setApiError('')
    setApiStatus('connected')
  }, [accessToken])

  useEffect(() => {
    if (!accessToken) return
    let active = true
    setApiStatus('connecting')
    setApiError('')
    request<{
      task: Task; agents: Agent[]; owners?: OwnerSummary[]; taskReceipts?: SignedReceipt[]
      taskAssignments?: TaskGrant[]; events: AuditEvent[]; messages: AgentMessage[]
      reputationEvents: ReputationEvent[]; discovery: DiscoveryCandidate[]
      attackReports: AttackReport[]; completed: number; agentMode: AgentMode
    }>('/dashboard', accessToken).then(data => {
      if (!active) return
      setTask(data.task)
      setAuto(data.task.id !== 'TASK-000' && !data.task.paused && Boolean(NEXT[data.task.status]))
      setWorkflowError('')
      setAgents(data.agents)
      setOwners(data.owners ?? [])
      setTaskReceipts(data.taskReceipts ?? [])
      setTaskAssignments(data.taskAssignments ?? [])
      setEvents(data.events)
      setMessages(data.messages)
      setReputationEvents(data.reputationEvents)
      setDiscovery(data.discovery)
      setAttackReports(data.attackReports)
      setCompleted(data.completed)
      setAgentMode(data.agentMode)
      setApiError('')
      setApiStatus('connected')
      request<AuditorKeyInfo>('/security/auditor-key', accessToken).then(key => {
        if (active) setAuditorKey(key)
      }).catch(() => {
        if (active) setAuditorKey(null)
      })
    }).catch(error => {
      if (!active) return
      setApiStatus('error')
      setApiError(error instanceof Error ? error.message : 'Backend connection failed.')
    })
    return () => { active = false }
  }, [accessToken, connectSeq])

  useEffect(() => {
    if (!auto || task.paused || !accessToken || !NEXT[task.status]) {
      if (auto && !NEXT[task.status]) setAuto(false)
      return
    }
    timer.current = window.setTimeout(async () => {
      try {
        await request(`/tasks/${encodeURIComponent(task.id)}/advance`, accessToken, { method: 'POST' })
        setWorkflowError('')
        await refresh()
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Could not advance the task.'
        setAuto(false)
        setWorkflowError(message)
        setToast(message)
        await refresh().catch(refreshError => {
          setApiStatus('error')
          setApiError(refreshError instanceof Error ? refreshError.message : 'Backend refresh failed.')
        })
      }
    }, STAGE_DELAY)
    return () => { if (timer.current !== undefined) window.clearTimeout(timer.current) }
  }, [accessToken, auto, refresh, task])

  useEffect(() => {
    if (!toast) return
    const id = window.setTimeout(() => setToast(''), 3500)
    return () => window.clearTimeout(id)
  }, [toast])

  const action = async <T,>(path: string, method: string, body?: unknown, token = accessToken): Promise<T> => {
    try {
      const result = await request<T>(path, token, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      await refresh()
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Backend action failed.'
      setToast(message)
      throw error
    }
  }

  const createTask = async (input: Pick<Task, 'topic' | 'difficulty' | 'count' | 'types'>) => {
    if (task.id !== 'TASK-000' && isActive(task)) {
      const message = `Finish or cancel ${task.id} before creating another task.`
      setToast(message)
      throw new Error(message)
    }
    const created = await action<Task>('/tasks', 'POST', input)
    setTask(created)
    setWorkflowError('')
    await action(`/tasks/${encodeURIComponent(created.id)}/start`, 'POST')
    setAuto(true)
    setToast(`${created.id} started in backend ${agentMode} mode`)
    return true
  }

  const startDemo = async () => {
    try {
      if (task.id !== 'TASK-000' && task.status === 'CREATED') {
        const started = events.some(event => event.taskId === task.id && event.type === 'TASK_STARTED')
        if (!started) {
          await action(`/tasks/${encodeURIComponent(task.id)}/start`, 'POST')
        }
        setWorkflowError('')
        setAuto(true)
        return true
      }
      if (task.id !== 'TASK-000' && isActive(task)) {
        if (!task.paused && !auto && NEXT[task.status]) {
          setWorkflowError('')
          await action(`/tasks/${encodeURIComponent(task.id)}/advance`, 'POST')
          setAuto(true)
          return true
        }
        setToast(`Finish or cancel ${task.id} before starting another task.`)
        return false
      }
      return await createTask({
        topic: task.topic || 'linear equations',
        difficulty: task.difficulty || 'Beginner',
        count: task.count || 5,
        types: task.types.length ? task.types : ['Linear', 'Quadratic'],
      })
    } catch {
      return false
    }
  }

  return {
    task, agents, owners, taskReceipts, taskAssignments, events, messages, reputationEvents, discovery, attackReports, completed, agentMode, auditorKey, auto, workflowError, toast, setToast,
    apiStatus, apiError, accessToken, adminToken, refresh,
    sessionActor,
    sessionAdminActor,
    sessionRoleLabel,
    sessionPermissions,
    authSubmitting,
    demoCredentials,
    reloadDemoCredentials: loadDemoCredentials,
    async enterAgentTrust(rawTeacherToken: string, rawAdminToken: string) {
      const userTok = rawTeacherToken.trim()
      const adminTok = rawAdminToken.trim()
      if (!userTok || !adminTok) {
        setApiStatus('error')
        setApiError('Enter both Demo User and Demo Admin tokens before continuing.')
        return false
      }
      setAuthSubmitting(true)
      setApiError('')
      try {
        const session = await request<UnifiedSessionInfo>('/auth/session', '', {
          method: 'POST',
          body: JSON.stringify({
            teacher_demo_token: userTok,
            demo_admin_token: adminTok,
          }),
        })
        if (!session.authenticated || !session.permissions.includes('admin')) {
          throw new Error('Server did not grant a unified Demo User + Admin session.')
        }
        setSessionActor(session.actor)
        setSessionAdminActor(session.admin_actor)
        setSessionRoleLabel(session.role_label)
        setSessionPermissions(session.permissions)
        setAdminToken(adminTok)
        setAccessToken(userTok)
        setConnectSeq(seq => seq + 1)
        return true
      } catch (error) {
        setApiStatus('error')
        setApiError(error instanceof Error ? error.message : 'Authentication failed.')
        return false
      } finally {
        setAuthSubmitting(false)
      }
    },
    disconnect() {
      setAuto(false)
      setAccessToken('')
      setAdminToken('')
      setSessionActor('')
      setSessionAdminActor('')
      setSessionRoleLabel('')
      setSessionPermissions([])
      setAuthSubmitting(false)
      setAuditorKey(null)
      setApiStatus('disconnected')
      setApiError('')
    },
    async getAgentReviews(agentId: string) {
      const res = await request<{ items: AgentReview[] }>(`/agents/${encodeURIComponent(agentId)}/reviews`, accessToken)
      return res.items
    },
    createTask,
    startDemo,
    async retryStage() {
      if (!isActive(task) || task.paused || !NEXT[task.status]) return false
      try {
        setWorkflowError('')
        await action(`/tasks/${encodeURIComponent(task.id)}/advance`, 'POST')
        setAuto(true)
        return true
      } catch (error) {
        setWorkflowError(error instanceof Error ? error.message : 'Could not advance the task.')
        return false
      }
    },
    async togglePause() {
      if (!isActive(task) || task.id === 'TASK-000') return
      try {
        const paused = !task.paused
        await action(`/tasks/${encodeURIComponent(task.id)}/pause`, 'PATCH', { paused })
        if (!paused) {
          setWorkflowError('')
          setAuto(true)
        }
        setToast(paused ? 'Task paused by backend' : 'Task resumed')
      } catch {
        return
      }
    },
    async cancel() {
      if (!isActive(task) || task.id === 'TASK-000') return
      try {
        setAuto(false)
        setWorkflowError('')
        await action(`/tasks/${encodeURIComponent(task.id)}/cancel`, 'POST')
        setToast(`${task.id} cancelled; backend rejects later actions`)
      } catch {
        return
      }
    },
    async approve() {
      if (task.status !== 'AWAITING_APPROVAL' || task.verification !== 'PASS') {
        setToast('Release is unavailable until backend verification passes.')
        return
      }
      try {
        await action(`/tasks/${encodeURIComponent(task.id)}/approve`, 'POST')
        setToast('Task output approved and released')
      } catch {
        return
      }
    },
    async register(agent: Pick<Agent, 'id' | 'name' | 'owner' | 'capabilities'> & { permissions?: string[] }) {
      await action('/agents/register', 'POST', agent)
      setToast(`${agent.id} registered; public-key proof is still pending`)
    },
    async createKeyChallenge(agentId: string) {
      return action<{ challenge_id: string; challenge: string; expires_at: string }>(
        `/agents/${encodeURIComponent(agentId)}/key-challenge`, 'POST',
      )
    },
    async proveAgentKey(agentId: string, proof: { challenge_id: string; key_id: string; public_key: string; signature: string }) {
      return action<Agent>(`/agents/${encodeURIComponent(agentId)}/prove-key`, 'POST', proof)
    },
    async runAttack(name: AttackName) {
      const attackToken = adminToken.trim() || accessToken.trim()
      if (!attackToken) {
        const message = 'Log in with unified Demo User + Admin credentials before running security scenarios.'
        setToast(message)
        throw new Error(message)
      }
      const pathByName: Record<AttackName, string> = {
        'Impersonation': 'impersonation',
        'Fake reviews': 'fake_reviews',
        'Bad work': 'bad_work',
      }
      try {
        const report = await action<AttackReport>(
          `/attacks/${pathByName[name]}/run`, 'POST', undefined, attackToken,
        )
        setToast(`${name}: ${report.outcome} · backend scenario`)
        return report
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Security scenario failed.'
        setToast(message)
        throw error
      }
    },
  }
}

const Ctx = createContext<ReturnType<typeof useStoreValue> | null>(null)
export const useStore = () => useContext(Ctx)!
export function StoreProvider({ children }: { children: ReactNode }) {
  return <Ctx.Provider value={useStoreValue()}>{children}</Ctx.Provider>
}
