import './style.css'
import {
  apiEnabled,
  apiLogin,
  apiResetAll,
  clearApiToken,
  subscribeAppEvents,
  subscribeFlight,
} from './api.js'
import { parseProjectXWorkbook } from './parser.js'
import { clearLocalSessions, getClassSession, listClassSessions, saveClassSession } from './sessions.js'
import {
  formatPct,
  loadStandings,
  rankSquadrons,
  squadronsForStandingsPhase,
  standingsPhaseLabel,
} from './standings.js'
import {
  SQUADRONS,
  flightsForSquadron,
  matrixGroupKey,
  matrixGroupLabel,
  squadronForFlightId,
  squadronsInFlights,
} from './squadrons.js'
import { findNotetaker, normalizeTaskCode, notetakersForVersion, NOTETAKERS } from './notetakers.js'
import { penaltiesForTask } from './penalties.js'
import { QUICK_STUDENT_COMMENTS } from './quickComments.js'
import { downloadAppBackup, downloadSquadronCsv } from './exportAll.js'
import { downloadPhasePdf, pdfSaveNeedsGesture, savePdfFile } from './taskPdf.js'
import {
  RUBRIC_CRITERIA,
  RUBRIC_LEVELS,
  normalizeRubric,
  rubricHasMarks,
  rubricLevelLabel,
} from './rubric.js'
import {
  addTaskComment,
  addTaskInjury,
  addTaskPenalty,
  adjustTaskTimer,
  applyRemoteFlightStudents,
  clearLocalAppData,
  clearTaskComments,
  clearTaskInjuries,
  clearTaskPenalties,
  clearTaskRubric,
  formatDuration,
  getClassId,
  getFlightLoadouts,
  getFlightStudents,
  getLoadoutForTask,
  getTaskElapsedMs,
  getTaskRecord,
  listFlightRecords,
  normalizeRecord,
  normalizeResult,
  pauseTaskTimer,
  removeTaskComment,
  removeTaskInjury,
  removeTaskPenalty,
  restartTaskTimer,
  restoreFlightBackupFromFile,
  setClassId,
  setFlightRoster,
  setRubricMark,
  setTaskGrade,
  startTaskTimer,
  syncFlightStudents,
  updateTaskPenalty,
} from './profile.js'

const AUTH_KEY = 'projx-auth-v1'
const THEME_KEY = 'projx-theme-v1'
const SESSION_KEY = 'projx-last-session-v1'
const APP_PASSWORD = 'redpants1950'
const RESET_PASSWORD = 'sosredpants1950'

let unsubscribeFlightLive = null
let unsubscribeAppLive = null
let homeSessionsTimer = null

function readStoredTheme() {
  try {
    const stored = localStorage.getItem(THEME_KEY)
    if (stored === 'light' || stored === 'dark') return stored
  } catch {
    /* ignore */
  }
  return 'dark'
}

function applyTheme(theme) {
  const next = theme === 'light' ? 'light' : 'dark'
  document.documentElement.setAttribute('data-theme', next)
  try {
    localStorage.setItem(THEME_KEY, next)
  } catch {
    /* ignore */
  }
  return next
}

function getTheme() {
  const attr = document.documentElement.getAttribute('data-theme')
  return attr === 'light' ? 'light' : 'dark'
}

function toggleTheme() {
  const next = getTheme() === 'light' ? 'dark' : 'light'
  applyTheme(next)
  return next
}

applyTheme(readStoredTheme())

function saveLastSession() {
  if (!state.workbook?.flights?.length || !state.flightId || !state.classId) return
  try {
    localStorage.setItem(
      SESSION_KEY,
      JSON.stringify({
        classId: state.classId,
        groupKey: state.groupKey || '',
        fileName: state.fileName || '',
        squadronId: state.squadronId,
        flightId: state.flightId,
        workbook: state.workbook,
        savedAt: new Date().toISOString(),
      }),
    )
  } catch {
    /* ignore quota / private mode */
  }
}

function readLastSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const data = JSON.parse(raw)
    if (!data?.classId || !data?.flightId || !Array.isArray(data?.workbook?.flights)) {
      return null
    }
    const flightOk = data.workbook.flights.some(
      (f) => String(f?.id || '').toUpperCase() === String(data.flightId).toUpperCase(),
    )
    return flightOk ? data : null
  } catch {
    return null
  }
}

function clearLastSession() {
  try {
    localStorage.removeItem(SESSION_KEY)
  } catch {
    /* ignore */
  }
}

function lastSessionStillLoaded(session) {
  if (!session?.classId) return false
  if (!apiEnabled()) return true
  if (!state.sessionsLoaded) return false
  const sessions = state.sessions || []
  if (!sessions.length) return true
  const classId = String(session.classId).toUpperCase()
  const groupKey = String(session.groupKey || '')
  return sessions.some((item) => {
    if (String(item.classId || '').toUpperCase() !== classId) return false
    if (groupKey) return String(item.groupKey || '') === groupKey
    return true
  })
}

function visibleLastSession() {
  const session = readLastSession()
  if (!session) return null
  if (apiEnabled() && !lastSessionStillLoaded(session)) {
    if (state.sessionsLoaded && (state.sessions || []).length) clearLastSession()
    return null
  }
  return session
}

async function resumeLastSchedule() {
  const session = readLastSession()
  if (!session) {
    setState({
      statusMessage: 'No saved schedule found. Select a class session.',
      error: '',
    })
    return
  }
  try {
    let workbook = session.workbook
    let fileName = session.fileName || session.workbook?.fileLabel || ''
    if (apiEnabled()) {
      const live = await getClassSession(session.classId, session.groupKey || '')
      if (!live?.workbook?.flights?.length) {
        clearLastSession()
        throw new Error('That class session is no longer loaded.')
      }
      workbook = live.workbook
      fileName = live.fileName || fileName
      session.groupKey = live.groupKey || session.groupKey
    }
    const flightOk = workbook.flights.some(
      (f) => String(f?.id || '').toUpperCase() === String(session.flightId).toUpperCase(),
    )
    if (!flightOk) {
      throw new Error('That flight is not in the loaded class matrix.')
    }
    setClassId(session.classId)
    state.classId = session.classId
    state.groupKey = session.groupKey || matrixGroupKey(squadronsInFlights(workbook.flights))
    state.workbook = workbook
    state.fileName = fileName
    state.squadronId = session.squadronId || null
    state.flightId = session.flightId
    state.activeTask = null
    state.taskRecord = null
    state.menuOpen = false
    state.resourceVersion = null
    state.resourceCode = null
    state.returnStep = 'schedule'
    state.error = ''
    state.step = 'schedule'
    state.statusMessage = `Resumed class ${session.classId} · flight ${session.flightId}`
    await preloadFlightRecords()
    saveLastSession()
    render()
  } catch (err) {
    setState({
      error: err.message || 'Could not resume the last schedule. Select a class session.',
      step: 'upload',
    })
  }
}

function isUnlocked() {
  try {
    return sessionStorage.getItem(AUTH_KEY) === '1'
  } catch {
    return false
  }
}

function unlockSession() {
  try {
    sessionStorage.setItem(AUTH_KEY, '1')
  } catch {
    /* ignore */
  }
  connectAppLive()
}

const APP_STEPS = new Set([
  'upload',
  'class-profile',
  'squadron',
  'flight',
  'schedule',
  'task',
  'resources-list',
  'resources-view',
  'standings',
  'settings',
])

const state = {
  unlocked: isUnlocked(),
  authError: '',
  step: 'upload',
  workbook: null,
  fileName: '',
  squadronId: null,
  flightId: null,
  activeTask: null,
  menuOpen: false,
  resourceVersion: null,
  resourceCode: null,
  returnStep: 'upload',
  classId: getClassId(),
  groupKey: '',
  taskRecord: null,
  recordCache: {},
  statusMessage: '',
  error: '',
  modal: null,
  sessions: [],
  sessionsLoaded: false,
  sessionsLoading: false,
  standings: null,
  standingsClassId: '',
  standingsClasses: [],
  standingsLoading: false,
  standingsError: '',
  standingsPhase: 'all',
}

const app = document.querySelector('#app')
let pendingPhasePdf = null

function asset(path) {
  const base = import.meta.env.BASE_URL || '/'
  return `${base}${path.replace(/^\//, '')}`
}

function setState(patch) {
  Object.assign(state, patch)
  render()
}

function selectedSquadron() {
  return SQUADRONS.find((s) => s.id === state.squadronId) || null
}

function selectedFlight() {
  if (!state.workbook) return null
  return state.workbook.flights.find((f) => f.id === state.flightId) || null
}

function activeTaskRecord() {
  const flight = selectedFlight()
  if (!flight || !state.activeTask) return null
  const list = flight[state.activeTask.phase]
  const task = list?.[state.activeTask.index]
  if (!task) return null
  return {
    ...task,
    phase: state.activeTask.phase,
    index: state.activeTask.index,
    phaseLabel: state.activeTask.phase === 'phase1' ? 'Phase I' : 'Phase II',
    dayLabel: state.activeTask.phase === 'phase1' ? 'Day 1' : 'Day 2',
  }
}

function cacheKey(taskCode) {
  return `${state.classId || ''}::${state.flightId || ''}::${taskCode}`.toUpperCase()
}

function cachedResult(taskCode) {
  return normalizeResult(state.recordCache[cacheKey(taskCode)]?.result || null)
}

function resultLabel(result) {
  const normalized = normalizeResult(result)
  if (normalized === 'complete') return 'Complete'
  if (normalized === 'incomplete') return 'Incomplete'
  return 'Not graded'
}

function allTaskCatalog() {
  return [...NOTETAKERS.A, ...NOTETAKERS.B].map((n) => ({
    code: n.code,
    title: n.title,
    label: `${n.code} · ${n.title}`,
  }))
}

function currentFlightStudents() {
  return getFlightStudents(state.classId || getClassId(), state.flightId)
}

function currentFlightLoadouts() {
  return getFlightLoadouts(state.classId || getClassId(), state.flightId)
}

function currentTaskLoadout(taskCode = activeTaskRecord()?.task) {
  return getLoadoutForTask(state.classId || getClassId(), state.flightId, taskCode)
}

function commentStudentsForTask(taskCode) {
  const roster = currentFlightStudents()
  const loadout = currentTaskLoadout(taskCode)
  if (!loadout?.studentIds?.length) {
    return { students: roster, leaderId: '' }
  }
  const selected = roster.filter((s) => loadout.studentIds.includes(s.id))
  return {
    students: selected.length ? selected : roster,
    leaderId: loadout.leaderId || '',
  }
}

function renderTaskLoadoutLine(taskCode) {
  const picker = commentStudentsForTask(taskCode)
  if (!picker.students.length || !currentTaskLoadout(taskCode)?.studentIds?.length) return ''
  const leader = picker.students.find((s) => s.id === picker.leaderId)
  const names = picker.students.map((s) => s.name).filter(Boolean)
  return `<p class="task-loadout-line"><strong>Loadout</strong>${
    leader ? ` · Leader ${escapeHtml(leader.name)}` : ''
  }${names.length ? ` · ${escapeHtml(names.join(', '))}` : ''}</p>`
}

/** Live penalty countdowns keyed by recorded penalty id. */
const penaltyTimers = new Map()
/** Penalty row to flash yellow after it is logged. */
let flashPenaltyId = null

function penaltyStoredRemaining(penalty) {
  const secs =
    typeof penalty?.seconds === 'number' && penalty.seconds > 0 ? penalty.seconds : null
  if (!secs) return null
  const started = Number(penalty.countdownStartedAt)
  if (Number.isFinite(started) && started > 0) {
    return Math.max(0, Math.ceil((started + secs * 1000 - Date.now()) / 1000))
  }
  return secs
}

function penaltyDisplaySeconds(penalty) {
  const live = penalty?.id ? penaltyCountdownLeft(penalty.id) : null
  if (live != null) return live
  return penaltyStoredRemaining(penalty)
}

function stopPenaltyCountdown(penaltyId) {
  const entry = penaltyTimers.get(penaltyId)
  if (!entry) return
  clearInterval(entry.tickId)
  penaltyTimers.delete(penaltyId)
}

function penaltyCountdownLeft(penaltyId) {
  const entry = penaltyTimers.get(penaltyId)
  if (!entry) return null
  return Math.max(0, Math.ceil((entry.endsAt - Date.now()) / 1000))
}

function startPenaltyCountdown(penaltyId, seconds, opts = {}) {
  const secs = Number(seconds)
  if (!penaltyId || !Number.isFinite(secs) || secs <= 0) {
    stopPenaltyCountdown(penaltyId)
    return
  }
  const startedAt = opts.startedAt || Date.now()
  stopPenaltyCountdown(penaltyId)
  const endsAt = Date.now() + secs * 1000
  const selectorId =
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(penaltyId)
      : String(penaltyId).replace(/"/g, '\\"')
  const tick = () => {
    const left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000))
    const label = app.querySelector(`[data-penalty-countdown="${selectorId}"]`)
    if (label) label.textContent = left > 0 ? `${left}s` : '0s'
    if (left <= 0) {
      stopPenaltyCountdown(penaltyId)
      const row = app.querySelector(`[data-recorded-penalty="${selectorId}"]`)
      if (row) {
        row.classList.add('is-timer-done')
        window.setTimeout(() => row.classList.remove('is-timer-done'), 2800)
      }
    }
  }
  const tickId = window.setInterval(tick, 200)
  penaltyTimers.set(penaltyId, { endsAt, tickId, startedAt })
  tick()
}

function isResourceStep(step = state.step) {
  return step === 'resources-list' || step === 'resources-view'
}

function isOverlayStep(step = state.step) {
  return isResourceStep(step) || step === 'standings' || step === 'settings'
}

function rememberReturnStep() {
  if (!isOverlayStep(state.step) && APP_STEPS.has(state.step)) {
    return state.step
  }
  return state.returnStep || 'upload'
}

function openResources(version) {
  setState({
    returnStep: rememberReturnStep(),
    step: 'resources-list',
    resourceVersion: version,
    resourceCode: null,
    menuOpen: false,
  })
}

function closeResources() {
  const back =
    state.returnStep && !isResourceStep(state.returnStep)
      ? state.returnStep
      : state.activeTask
        ? 'task'
        : state.flightId
          ? 'schedule'
          : 'upload'
  setState({
    step: back,
    resourceVersion: null,
    resourceCode: null,
    menuOpen: false,
  })
  if (back === 'task' || back === 'schedule') {
    void bootstrapStepData()
  }
}

function resourcesBackLabel() {
  if (state.returnStep === 'task' || state.activeTask) return 'Back to scoring'
  if (state.returnStep === 'schedule' || state.flightId) return 'Back to schedule'
  return 'Back'
}

function canGoBack(step = state.step) {
  if (step === 'upload' || step === 'lock') return false
  return true
}

async function goBack() {
  const step = state.step
  state.menuOpen = false

  if (step === 'resources-view') {
    setState({ step: 'resources-list', resourceCode: null, menuOpen: false })
    return
  }
  if (step === 'resources-list') {
    closeResources()
    return
  }
  if (step === 'standings' || step === 'settings') {
    const back =
      state.returnStep && !isOverlayStep(state.returnStep) ? state.returnStep : 'upload'
    setState({ step: back, menuOpen: false, standingsError: '' })
    return
  }
  if (step === 'task') {
    state.activeTask = null
    state.taskRecord = null
    state.step = 'schedule'
    render()
    try {
      await preloadFlightRecords()
      render()
    } catch {
      render()
    }
    return
  }
  if (step === 'schedule') {
    setState({
      step: 'flight',
      flightId: null,
      activeTask: null,
      menuOpen: false,
      taskRecord: null,
    })
    return
  }
  if (step === 'flight') {
    setState({
      step: 'squadron',
      squadronId: null,
      flightId: null,
      activeTask: null,
      menuOpen: false,
      taskRecord: null,
    })
    return
  }
  if (step === 'squadron') {
    setState({
      step: 'upload',
      squadronId: null,
      flightId: null,
      activeTask: null,
      menuOpen: false,
    })
    void refreshClassSessions()
    return
  }
  if (step === 'class-profile') {
    setState({
      step: 'upload',
      squadronId: null,
      flightId: null,
      activeTask: null,
      menuOpen: false,
      error: '',
    })
  }
}

function resetToUpload() {
  disconnectFlightLive()
  setState({
    step: 'upload',
    squadronId: null,
    flightId: null,
    activeTask: null,
    menuOpen: false,
    resourceVersion: null,
    resourceCode: null,
    returnStep: 'upload',
    taskRecord: null,
    recordCache: {},
    statusMessage: '',
    error: '',
  })
  void refreshClassSessions()
}

let applyingAppReset = false

async function applyAppDataReset({ remote = false } = {}) {
  if (applyingAppReset) return
  applyingAppReset = true
  try {
    disconnectFlightLive()
    clearLastSession()
    clearLocalSessions()
    await clearLocalAppData()
    setState({
      step: 'upload',
      workbook: null,
      fileName: '',
      squadronId: null,
      flightId: null,
      activeTask: null,
      menuOpen: false,
      resourceVersion: null,
      resourceCode: null,
      returnStep: 'upload',
      classId: '',
      groupKey: '',
      taskRecord: null,
      recordCache: {},
      sessions: [],
      sessionsLoaded: true,
      modal: null,
      error: '',
      statusMessage: remote
        ? 'App data was reset from another device.'
        : 'All app data has been wiped.',
    })
  } finally {
    applyingAppReset = false
  }
}

async function handleResetAllData() {
  const password = window.prompt('Enter the reset password to wipe all app data:')
  if (password == null) {
    setState({ menuOpen: false, statusMessage: 'Reset cancelled.' })
    return
  }
  try {
    if (apiEnabled()) {
      await apiResetAll(password)
    } else if (password !== RESET_PASSWORD) {
      throw new Error('Incorrect reset password.')
    }
    await applyAppDataReset()
  } catch (err) {
    setState({
      menuOpen: false,
      error: err.message || 'Could not reset app data.',
    })
  }
}

function requireClassId() {
  let classId = state.classId || getClassId()
  if (!classId) {
    const entered = window.prompt(
      'Enter the class name (example: 26G):',
      '26G',
    )
    if (!entered || !entered.trim()) return null
    classId = setClassId(entered.trim())
    state.classId = classId
  }
  return classId
}

async function refreshTaskRecord() {
  const task = activeTaskRecord()
  if (!task || !state.flightId) {
    state.taskRecord = null
    return
  }
  const classId = state.classId || getClassId()
  if (!classId) {
    state.taskRecord = null
    return
  }
  const record = await getTaskRecord(classId, state.flightId, task.task)
  state.taskRecord = record
  state.recordCache[cacheKey(task.task)] = record
}

async function preloadFlightRecords() {
  const flight = selectedFlight()
  const classId = state.classId || getClassId()
  if (!flight || !classId) return
  connectFlightLive(classId, flight.id)
  try {
    const records = await listFlightRecords(classId, flight.id)
    const cache = { ...state.recordCache }
    for (const record of records) {
      if (record?.taskCode) cache[cacheKey(record.taskCode)] = record
    }
    state.recordCache = cache
  } catch (err) {
    state.statusMessage = `Live scores paused (${err.message || 'server busy'}). Schedule is still available.`
  }
  await syncFlightStudents(classId, flight.id).catch(() => null)
}

let liveRenderTimer = null

function scheduleLiveRender() {
  if (liveRenderTimer != null) return
  liveRenderTimer = window.setTimeout(() => {
    liveRenderTimer = null
    render()
  }, 200)
}

function disconnectFlightLive() {
  if (typeof unsubscribeFlightLive === 'function') {
    unsubscribeFlightLive()
  }
  unsubscribeFlightLive = null
}

function disconnectAppLive() {
  if (typeof unsubscribeAppLive === 'function') {
    unsubscribeAppLive()
  }
  unsubscribeAppLive = null
}

function connectAppLive() {
  if (unsubscribeAppLive || !apiEnabled() || !state.unlocked) return
  unsubscribeAppLive = subscribeAppEvents({
    onDataReset: () => {
      void applyAppDataReset({ remote: true })
    },
    onSessionUpdated: () => {
      void refreshClassSessions()
    },
  })
}

function stopHomeSessionWatch() {
  if (homeSessionsTimer) {
    clearInterval(homeSessionsTimer)
    homeSessionsTimer = null
  }
}

function startHomeSessionWatch() {
  if (homeSessionsTimer || !apiEnabled() || !state.unlocked || state.step !== 'upload') return
  homeSessionsTimer = setInterval(() => {
    if (state.step !== 'upload' || !state.unlocked) {
      stopHomeSessionWatch()
      return
    }
    void refreshClassSessions()
  }, 45000)
}

function connectFlightLive(classId, flightId) {
  disconnectFlightLive()
  if (!apiEnabled() || !classId || !flightId) return

  unsubscribeFlightLive = subscribeFlight(classId, flightId, {
    onRecordUpdated: ({ record }) => {
      if (!record?.taskCode) return
      const normalized = normalizeRecord(
        record,
        classId,
        flightId,
        record.taskCode,
      )
      state.recordCache[cacheKey(record.taskCode)] = normalized
      const active = activeTaskRecord()
      const activeCode = normalizeTaskCode(active?.task) || active?.task || ''
      if (
        active &&
        String(activeCode).toUpperCase() === String(record.taskCode).toUpperCase()
      ) {
        state.taskRecord = normalized
      }
      scheduleLiveRender()
    },
    onRecordDeleted: ({ taskCode }) => {
      if (!taskCode) return
      delete state.recordCache[cacheKey(taskCode)]
      const active = activeTaskRecord()
      const activeCode = normalizeTaskCode(active?.task) || active?.task || ''
      if (
        active &&
        String(activeCode).toUpperCase() === String(taskCode).toUpperCase()
      ) {
        state.taskRecord = null
      }
      scheduleLiveRender()
    },
    onStudentsUpdated: ({ students, loadouts }) => {
      applyRemoteFlightStudents(classId, flightId, students || [], loadouts)
      scheduleLiveRender()
    },
    onSessionUpdated: ({ classId: nextClass, groupKey }) => {
      if (String(nextClass || '').toUpperCase() !== String(classId).toUpperCase()) return
      if (groupKey && state.groupKey && groupKey !== state.groupKey) return
      void reloadCurrentClassMatrix()
    },
    onDataReset: () => {
      void applyAppDataReset({ remote: true })
    },
  })
}

async function refreshClassSessions({ renderHome = true } = {}) {
  if (state.sessionsLoading) return
  state.sessionsLoading = true
  try {
    const sessions = await listClassSessions()
    state.sessions = Array.isArray(sessions) ? sessions : state.sessions
    state.sessionsLoaded = true
  } catch {
    state.sessionsLoaded = true
  } finally {
    state.sessionsLoading = false
  }
  if (renderHome && state.unlocked && state.step === 'upload') render()
}

async function reloadCurrentClassMatrix() {
  const classId = state.classId || getClassId()
  if (!classId) return
  try {
    const session = await getClassSession(classId, state.groupKey || '')
    if (!session?.workbook?.flights?.length) return
    state.workbook = session.workbook
    state.groupKey = session.groupKey || state.groupKey
    state.fileName = session.fileName || session.workbook.fileLabel || state.fileName
    if (state.step === 'schedule' || state.step === 'task') {
      await preloadFlightRecords()
    }
    render()
  } catch {
    /* keep the in-memory matrix */
  }
}

async function selectClassSession(classId, groupKey = '', squadronId = '') {
  const id = String(classId || '').trim().toUpperCase()
  if (!id) return
  try {
    const session = await getClassSession(id, groupKey)
    if (!session?.workbook?.flights?.length) {
      throw new Error('No Data Entry Matrix is loaded for that class yet.')
    }
    const squadrons = squadronsInFlights(session.workbook.flights)
    const nextSquadron =
      squadrons.find((s) => s.id === squadronId)?.id || (squadrons.length === 1 ? squadrons[0].id : '')
    setClassId(id)
    disconnectFlightLive()
    setState({
      classId: id,
      groupKey: session.groupKey || groupKey || matrixGroupKey(squadrons),
      workbook: session.workbook,
      fileName: session.fileName || session.workbook.fileLabel || '',
      step: nextSquadron ? 'flight' : 'squadron',
      squadronId: nextSquadron || null,
      flightId: null,
      activeTask: null,
      menuOpen: false,
      returnStep: nextSquadron ? 'flight' : 'squadron',
      taskRecord: null,
      recordCache: {},
      error: '',
      statusMessage: nextSquadron
        ? `Class ${id} · ${matrixGroupLabel(squadrons)} · ${squadrons.find((s) => s.id === nextSquadron)?.name || nextSquadron}`
        : `Class ${id} · ${matrixGroupLabel(squadrons)}`,
    })
  } catch (err) {
    const local = readLastSession()
    const localOk =
      local?.workbook?.flights?.length &&
      String(local.classId || '').toUpperCase() === id &&
      (!groupKey || String(local.groupKey || '') === String(groupKey))
    if (localOk) {
      const squadrons = squadronsInFlights(local.workbook.flights)
      const nextSquadron =
        squadrons.find((s) => s.id === squadronId)?.id ||
        local.squadronId ||
        (squadrons.length === 1 ? squadrons[0].id : '')
      setClassId(id)
      disconnectFlightLive()
      setState({
        classId: id,
        groupKey: local.groupKey || groupKey || matrixGroupKey(squadrons),
        workbook: local.workbook,
        fileName: local.fileName || local.workbook.fileLabel || '',
        step: nextSquadron ? 'flight' : 'squadron',
        squadronId: nextSquadron || null,
        flightId: null,
        activeTask: null,
        menuOpen: false,
        returnStep: nextSquadron ? 'flight' : 'squadron',
        taskRecord: null,
        error: '',
        statusMessage: 'Opened the saved schedule while live sync recovers.',
      })
      return
    }
    setState({
      error: err.message || 'Could not open that class session.',
      menuOpen: false,
    })
  }
}

async function handleMatrixUpload(file) {
  if (!file) return
  const okType =
    /\.xlsx?$/i.test(file.name) ||
    file.type.includes('sheet') ||
    file.type.includes('excel')

  if (!okType) {
    setState({ error: 'Please upload an Excel workbook (.xlsx).', menuOpen: false })
    return
  }

  try {
    const buffer = await file.arrayBuffer()
    const workbook = parseProjectXWorkbook(buffer)
    workbook.fileLabel = file.name
    const detected = squadronsInFlights(workbook.flights)
    const pairLabel = matrixGroupLabel(detected)
    const groupKey = matrixGroupKey(detected)
    if (!detected.length) {
      throw new Error('Could not recognize any SOS squadrons in that matrix.')
    }
    const entered = window.prompt(
      `This matrix is for ${pairLabel}.\nEnter the class name (example: 26G):`,
      state.classId || getClassId() || '',
    )
    if (!entered || !entered.trim()) {
      setState({ menuOpen: false, statusMessage: 'Matrix load cancelled.' })
      return
    }
    const classId = String(entered.trim()).toUpperCase()
    const saved = await saveClassSession(classId, { fileName: file.name, workbook })
    await refreshClassSessions({ renderHome: false })
    const savedKey = saved?.groupKey || groupKey
    const switchNow = state.step === 'upload' || !state.workbook
    const sameMatrix =
      String(state.classId || '').toUpperCase() === classId &&
      String(state.groupKey || '') === savedKey
    if (switchNow || sameMatrix) setClassId(classId)
    setState({
      classId: switchNow || sameMatrix ? classId : state.classId,
      groupKey: switchNow || sameMatrix ? savedKey : state.groupKey,
      workbook: sameMatrix || switchNow ? workbook : state.workbook,
      fileName: sameMatrix || switchNow ? file.name : state.fileName,
      menuOpen: false,
      error: '',
      statusMessage: `Loaded ${pairLabel} for class ${classId}. Instructors can tap their squadron on the home screen.`,
    })
    if (sameMatrix && (state.step === 'schedule' || state.step === 'task')) {
      await preloadFlightRecords()
      render()
    }
  } catch (err) {
    console.error(err)
    setState({
      error: err.message || 'Could not load that workbook.',
      menuOpen: false,
    })
  }
}

function topBar(extraActions = '') {
  const classChip = state.classId
    ? `<span class="file-chip" title="Class profile">${escapeHtml(state.classId)}</span>`
    : ''
  const backBtn = canGoBack()
    ? `<button type="button" class="btn btn-back" data-action="go-back" aria-label="Go back to previous screen">Back</button>`
    : ''
  return `
    <header class="topbar">
      <div class="brand-mark">
        <span class="eyebrow">Squadron Officer School</span>
  </div>
      <div class="nav-actions">${backBtn}${classChip}${extraActions}</div>
    </header>
  `
}

function renderSideMenu() {
  const open = state.menuOpen
  const theme = getTheme()
  const themeLabel = theme === 'light' ? 'Dark mode' : 'Light mode'
  const themeMeta =
    theme === 'light' ? 'Switch to the dark Air Force look' : 'Switch to a brighter daylight look'
  return `
    <button
      type="button"
      class="menu-toggle${open ? ' is-open' : ''}"
      data-action="toggle-menu"
      aria-expanded="${open ? 'true' : 'false'}"
      aria-controls="side-menu"
      aria-label="Open menu"
    >
      <span></span><span></span><span></span>
    </button>
    <div class="menu-backdrop${open ? ' is-open' : ''}" data-action="close-menu" ${open ? '' : 'hidden'}></div>
    <aside id="side-menu" class="side-menu${open ? ' is-open' : ''}" aria-hidden="${open ? 'false' : 'true'}">
      <div class="side-menu-head">
        <div class="side-menu-title-block">
          <p class="side-menu-kicker">Instructor tools</p>
          <h2>Menu</h2>
        </div>
        <button type="button" class="side-menu-close-btn" data-action="close-menu">Close</button>
      </div>
      <nav class="side-menu-nav" aria-label="Resources">
        <p class="side-menu-section">Appearance</p>
        <button type="button" class="side-menu-link" data-action="toggle-theme" aria-pressed="${theme === 'light' ? 'true' : 'false'}">
          <span class="side-menu-link-title">${escapeHtml(themeLabel)}</span>
          <span class="side-menu-link-meta">${escapeHtml(themeMeta)}</span>
        </button>
        <p class="side-menu-section">Class session</p>
        <button type="button" class="side-menu-link" data-action="load-matrix">
          <span class="side-menu-link-title">Load data entry matrix</span>
          <span class="side-menu-link-meta">Two files per class, two squadrons each</span>
        </button>
        <input id="matrix-upload-input" class="sr-only" type="file" accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" tabindex="-1" />
        <button type="button" class="side-menu-link" data-action="choose-class">
          <span class="side-menu-link-title">${state.classId ? escapeHtml(state.classId) : 'Choose class'}</span>
          <span class="side-menu-link-meta">${
            state.classId
              ? 'Switch class session'
              : 'Select a class already loaded'
          }</span>
        </button>
        <p class="side-menu-note">${
          apiEnabled()
            ? 'Load two matrices per class (for example Bulls & Tigers, then Knights & Centurions). Instructors tap their squadron on the home screen. Progress syncs live across devices.'
            : 'Load two matrices per class (for example Bulls & Tigers, then Knights & Centurions). Instructors tap their squadron on the home screen.'
        }</p>
        <button type="button" class="side-menu-link" data-action="open-standings">
          <span class="side-menu-link-title">Graph</span>
          <span class="side-menu-link-meta">Squadron complete vs incomplete standings</span>
        </button>
        <button type="button" class="side-menu-link" data-action="open-settings">
          <span class="side-menu-link-title">Settings</span>
          <span class="side-menu-link-meta">Backup, restore, and reset data</span>
        </button>
        <p class="side-menu-section">TASK Resources</p>
        <button type="button" class="side-menu-link" data-resource-version="A">
          <span class="side-menu-link-title">Version A</span>
          <span class="side-menu-link-meta">Tasks 1A–22A</span>
        </button>
        <button type="button" class="side-menu-link" data-resource-version="B">
          <span class="side-menu-link-title">Version B</span>
          <span class="side-menu-link-meta">Tasks 1B–22B</span>
        </button>
      </nav>
    </aside>
  `
}

function renderLock() {
  return `
    <div class="shell lock-shell">
      <section class="lock-panel">
        <span class="eyebrow" style="color:var(--af-gold);font-family:var(--font-display);letter-spacing:.22em;text-transform:uppercase;font-size:.8rem;font-weight:600">Squadron Officer School</span>
        <h1>Project X</h1>
        <p class="lede">Instructor access required</p>
        <form id="lock-form" class="lock-form" autocomplete="current-password">
          <label class="lock-label" for="app-password">Password</label>
          <input
            id="app-password"
            name="password"
            type="password"
            class="lock-input"
            placeholder="Enter password"
            required
            autofocus
          />
          ${state.authError ? `<p class="error" role="alert">${escapeHtml(state.authError)}</p>` : ''}
          <button type="submit" class="btn btn-primary lock-submit">Unlock</button>
        </form>
      </section>
    </div>
  `
}

function renderMatrixGroups() {
  const sessions = state.sessions || []
  const byClass = new Map()
  for (const session of sessions) {
    const classId = session.classId
    if (!byClass.has(classId)) byClass.set(classId, [])
    byClass.get(classId).push(session)
  }
  if (!byClass.size) return ''

  return [...byClass.entries()]
    .map(([classId, groups]) => {
      const cards = groups
        .map((session) => {
          const usable = (session.squadronIds || [])
            .map((id) => SQUADRONS.find((s) => s.id === id))
            .filter(Boolean)
          const pair = matrixGroupLabel(usable)
          const buttons = usable
            .map(
              (sq) => `
              <button
                type="button"
                class="matrix-squadron-btn"
                data-action="select-squadron-matrix"
                data-class-id="${escapeHtml(classId)}"
                data-group-key="${escapeHtml(session.groupKey || '')}"
                data-squadron-id="${escapeHtml(sq.id)}"
                style="--accent:${sq.accent}"
              >
                <img src="${asset(sq.logo)}" alt="${escapeHtml(sq.name)} squadron logo" />
                <span class="name">${escapeHtml(sq.name)}</span>
                <span class="unit">${escapeHtml(sq.unit)}</span>
              </button>
            `,
            )
            .join('')
          return `
            <article class="matrix-card">
              <div class="matrix-card-head">
                <p class="matrix-pair">${escapeHtml(pair)}</p>
                <p class="matrix-count">${session.flightCount || 0} flights</p>
              </div>
              <div class="matrix-squadron-grid">${buttons || `<p class="empty-phase">No recognized squadrons in ${escapeHtml(session.fileName || 'this file')}.</p>`}</div>
            </article>
          `
        })
        .join('')
      return `
        <section class="class-matrix-block">
          <h3 class="class-matrix-title">${escapeHtml(classId)}</h3>
          <div class="matrix-card-list">${cards}</div>
        </section>
      `
    })
    .join('')
}

function renderUpload() {
  const lastSession = visibleLastSession()
  const resumeLabel = lastSession
    ? `Return to last schedule · ${lastSession.classId} / ${lastSession.flightId}`
    : ''
  const sessions = state.sessions || []
  const matrixGroups = renderMatrixGroups()
  return `
    <div class="shell">
      ${topBar()}
      <section class="hero">
        <div class="hero-copy">
          <span class="eyebrow" style="color:var(--af-gold);font-family:var(--font-display);letter-spacing:.22em;text-transform:uppercase;font-size:.8rem;font-weight:600">United States Air Force</span>
          <h1>Project X</h1>
          <p class="lede">Tap your squadron. Each class has two matrices running at the same time — for example Bulls &amp; Tigers, and Knights &amp; Centurions.</p>
          <div class="hero-meta">
            <span>Phase I · Day 1</span>
            <span>Phase II · Day 2</span>
            <span>Instructor View</span>
          </div>
          ${
            lastSession
              ? `<div class="hero-actions">
            <button type="button" class="btn btn-primary hero-start-btn" data-action="resume-last-schedule">
              ${escapeHtml(resumeLabel)}
            </button>
          </div>`
              : ''
          }
        </div>
        <div class="upload-panel">
          <h2 class="upload-panel-title">Class sessions</h2>
          ${
            sessions.length
              ? `<div class="class-matrix-list">${matrixGroups}</div>`
              : `<div class="upload-zone upload-zone-static">
            <h2>${state.sessionsLoaded ? 'No class matrix loaded' : 'Loading class sessions…'}</h2>
            <p>Open the menu and choose <strong>Load data entry matrix</strong>. Load both squadron-pair files for the class.</p>
          </div>`
          }
          ${state.statusMessage && state.step === 'upload' ? `<p class="status-message">${escapeHtml(state.statusMessage)}</p>` : ''}
          ${state.error ? `<p class="error" role="alert">${escapeHtml(state.error)}</p>` : ''}
        </div>
      </section>
      <p class="footer-note">${
        lastSession
          ? 'Refresh-safe: return to last schedule, or tap your squadron above.'
          : 'Course director: load both matrices from the menu. Instructors: tap your squadron, then pick the flight.'
      }</p>
    </div>
  `
}

function renderClassProfile() {
  const hasWorkbook = Boolean(state.workbook)
  const actions = hasWorkbook
    ? `<span class="file-chip" title="${escapeHtml(state.fileName)}">${escapeHtml(state.fileName)}</span>`
    : ''
  const suggested = state.classId || ''

  return `
    <div class="shell">
      ${topBar(actions)}
      <div class="section-head">
        <span class="eyebrow" style="color:var(--af-gold);font-family:var(--font-display);letter-spacing:.22em;text-transform:uppercase;font-size:.8rem;font-weight:600">New class session · Step 1</span>
        <h1>Identify class</h1>
        <p>Enter the class name, then pick your flight. ${
          apiEnabled()
            ? 'Progress syncs live across devices — use Settings for backups and Flight Report for phase downloads.'
            : 'Progress auto-saves in this browser — use Settings for backups and Flight Report for phase downloads.'
        }</p>
      </div>
      <form id="class-profile-form" class="class-profile-panel" autocomplete="off">
        <label class="lock-label" for="class-id-input">Class name</label>
        <input
          id="class-id-input"
          name="classId"
          type="text"
          class="lock-input"
          value="${escapeHtml(suggested)}"
          placeholder="26G"
          required
          maxlength="32"
          autofocus
        />
        <p class="class-profile-hint">Saves under class <strong>${escapeHtml(suggested || '26G')}</strong> for this flight’s tasks.</p>

        ${state.statusMessage && state.step === 'class-profile' ? `<p class="status-message class-profile-status">${escapeHtml(state.statusMessage)}</p>` : ''}
        ${state.error ? `<p class="error" role="alert">${escapeHtml(state.error)}</p>` : ''}
        <button type="submit" class="btn btn-primary lock-submit">
          ${hasWorkbook ? 'Continue to squadrons' : 'Continue'}
        </button>
      </form>
    </div>
  `
}

function renderSquadron() {
  const flights = state.workbook?.flights || []
  const actions = `
    <span class="file-chip" title="${escapeHtml(state.fileName)}">${escapeHtml(state.fileName)}</span>
    <button type="button" class="btn" data-action="reset">Change class</button>
  `

  const present = squadronsInFlights(flights)
  const cards = (present.length ? present : SQUADRONS).map((sq) => {
    const count = flightsForSquadron(flights, sq.id).length
    const disabled = count === 0
    return `
      <button
        type="button"
        class="squadron-option${disabled ? ' disabled' : ''}"
        data-squadron="${sq.id}"
        ${disabled ? 'disabled' : ''}
        style="--accent:${sq.accent}"
      >
        <img src="${asset(sq.logo)}" alt="${escapeHtml(sq.name)} squadron logo" />
        <p class="name">${escapeHtml(sq.name)}</p>
        <p class="unit">${escapeHtml(sq.unit)}</p>
        <p class="count">${count ? `${count} flight${count === 1 ? '' : 's'} in file` : 'None in this file'}</p>
      </button>
    `
  }).join('')

  return `
    <div class="shell">
      ${topBar(actions)}
      <div class="section-head">
        <span class="eyebrow" style="color:var(--af-gold);font-family:var(--font-display);letter-spacing:.22em;text-transform:uppercase;font-size:.8rem;font-weight:600">Class ${escapeHtml(state.classId || '')} · ${escapeHtml(matrixGroupLabel(squadronsInFlights(flights)))}</span>
        <h1>Select your squadron</h1>
        <p>This matrix is for ${escapeHtml(matrixGroupLabel(squadronsInFlights(flights)))}. Choose the squadron you are instructing, then pick the flight.</p>
      </div>
      <div class="squadron-grid">${cards}</div>
    </div>
  `
}

function renderFlight() {
  const sq = selectedSquadron()
  const flights = flightsForSquadron(state.workbook?.flights || [], state.squadronId)
  const actions = `
    <button type="button" class="btn" data-action="reset">Change class</button>
  `

  const options = flights
    .map(
      (f, i) => `
      <button type="button" class="flight-option" data-flight="${f.id}" style="animation-delay:${i * 30}ms">
        ${escapeHtml(f.displayId)}
      </button>
    `,
    )
    .join('')

  return `
    <div class="shell">
      ${topBar(actions)}
      <div class="section-head">
        <span class="eyebrow" style="color:var(--af-gold);font-family:var(--font-display);letter-spacing:.22em;text-transform:uppercase;font-size:.8rem;font-weight:600">${escapeHtml(sq?.unit || '')}</span>
        <h1>${escapeHtml(sq?.name || '')} flights</h1>
        <p>Select the flight for class <strong>${escapeHtml(state.classId || '{class}')}</strong>. Task data saves under ${escapeHtml(state.classId || '{class}')} / flight / task.</p>
      </div>
      <div class="flight-grid">${options || '<p class="empty-phase">No flights for this squadron in the uploaded file.</p>'}</div>
    </div>
  `
}

function renderTaskRail(tasks, phase) {
  if (!tasks?.length) {
    return `<p class="empty-phase">No tasks listed for this phase.</p>`
  }
  return `
    <div class="task-rail">
      ${tasks
        .map((t, index) => {
          const result = cachedResult(t.task)
          const statusClass = result ? ` is-${result}` : ''
          const note = findNotetaker(t.task)
          const code = normalizeTaskCode(t.task) || t.task
          const label = note?.title ? `${code}: ${note.title}` : code
          return `
        <button
          type="button"
          class="task-slot${statusClass}"
          data-open-task="${phase}:${index}"
          title="${escapeHtml(label)}"
          aria-label="Open task ${escapeHtml(label)}, order ${t.order ?? 'unspecified'}${result ? `, ${result}` : ''}"
        >
          <span class="order">Order ${t.order ?? '—'}</span>
          <span class="code">${escapeHtml(code)}</span>
          <span class="status-badge">${escapeHtml(resultLabel(result))}</span>
        </button>
      `
        })
        .join('')}
    </div>
  `
}

function phaseProgress(tasks) {
  if (!tasks?.length) return ''
  let complete = 0
  let incomplete = 0
  for (const t of tasks) {
    const r = cachedResult(t.task)
    if (r === 'complete') complete += 1
    if (r === 'incomplete') incomplete += 1
  }
  const graded = complete + incomplete
  return `<span class="phase-progress">${graded}/${tasks.length} graded · ${complete} complete · ${incomplete} incomplete</span>`
}

function renderSchedule() {
  const sq = selectedSquadron() || squadronForFlightId(state.flightId) || SQUADRONS[0]
  const flight = selectedFlight()
  const students = currentFlightStudents()
  const actions = `
    <button type="button" class="btn" data-action="reset">Change class</button>
  `
  if (!flight) {
    return `
      <div class="shell">
        ${topBar(actions)}
        <div class="section-head">
          <h1>Schedule unavailable</h1>
          <p>The class matrix is not loaded on this device. Return home and open your squadron again — scores already saved will still be there.</p>
        </div>
        <button type="button" class="btn btn-primary" data-action="reset">Return to home</button>
      </div>
    `
  }

  return `
    <div class="shell">
      ${topBar(actions)}
      <div class="schedule-hero">
        <img src="${asset(sq.logo)}" alt="${escapeHtml(sq.name)} logo" />
  <div>
          <span class="eyebrow" style="color:var(--af-gold);font-family:var(--font-display);letter-spacing:.22em;text-transform:uppercase;font-size:.8rem;font-weight:600">${escapeHtml(sq.unit)} · ${escapeHtml(sq.motto)}</span>
          <h1>Flight ${escapeHtml(flight.displayId)}</h1>
          <p class="sub">Tap a task to grade, log penalties, and add comments. ${
            apiEnabled()
              ? 'Progress syncs live across devices.'
              : 'Progress auto-saves in this browser.'
          } Download a backup from Settings; download each phase PDF from the Phase I / Phase II sections below.</p>
        </div>
      </div>

      <div class="schedule-toolbar">
        <button type="button" class="btn btn-primary" data-action="open-task-change">Task change</button>
        <button type="button" class="btn btn-primary" data-action="open-student-names">Enter/Edit Student Names</button>
      </div>
      <details class="students-dropdown">
        <summary class="students-dropdown-toggle">
          Students${students.length ? ` (${students.length})` : ''}
        </summary>
        ${
          students.length
            ? `<ul class="students-dropdown-list">
                ${students.map((s) => `<li>${escapeHtml(s.name)}</li>`).join('')}
              </ul>`
            : `<p class="students-dropdown-empty">No student names entered yet.</p>`
        }
        ${
          currentFlightLoadouts().length
            ? `<ul class="students-dropdown-list loadout-summary-list">
                ${currentFlightLoadouts()
                  .map((item) => {
                    const leader = students.find((s) => s.id === item.leaderId)
                    const names = item.studentIds
                      .map((id) => students.find((s) => s.id === id)?.name)
                      .filter(Boolean)
                    return `<li><strong>${escapeHtml(item.taskCode)}</strong>${
                      leader ? ` · Leader ${escapeHtml(leader.name)}` : ''
                    }${names.length ? ` · ${escapeHtml(names.join(', '))}` : ''}</li>`
                  })
                  .join('')}
              </ul>`
            : ''
        }
      </details>

      <section class="phase-block">
        <header>
          <div>
            <h2>Phase I</h2>
            ${phaseProgress(flight.phase1)}
          </div>
          <span class="day">Day 1</span>
        </header>
        ${renderTaskRail(flight.phase1, 'phase1')}
        <button type="button" class="btn btn-primary btn-flight-report" data-action="download-flight-report" data-phase="1">
          Download Phase I PDF
        </button>
      </section>

      <section class="phase-block">
        <header>
          <div>
            <h2>Phase II</h2>
            ${phaseProgress(flight.phase2)}
          </div>
          <span class="day">Day 2</span>
        </header>
        ${renderTaskRail(flight.phase2, 'phase2')}
        <button type="button" class="btn btn-primary btn-flight-report" data-action="download-flight-report" data-phase="2">
          Download Phase II PDF
        </button>
      </section>
      ${state.statusMessage && state.step === 'schedule' ? `<p class="status-message schedule-status">${escapeHtml(state.statusMessage)}</p>` : ''}
    </div>
  `
}

function formatWhen(iso) {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleString()
  } catch {
    return iso
  }
}

/** Timer mark when a penalty/comment was logged (preferred UI stamp). */
function formatTimerAt(entry) {
  if (typeof entry?.timerMs === 'number' && Number.isFinite(entry.timerMs) && entry.timerMs >= 0) {
    return `Timer ${formatDuration(entry.timerMs)}`
  }
  return 'Timer —'
}

function injurySeverityLabel(severity) {
  if (severity === 'major') return 'Major injury'
  if (severity === 'minor') return 'Minor injury'
  return 'Injury'
}

function injuryHaynesLabel(haynesCalled) {
  if (haynesCalled === 'yes') return 'HAYNES called: Yes'
  if (haynesCalled === 'no') return 'HAYNES called: No'
  // Legacy halt/pause values from earlier builds
  if (haynesCalled === 'halted') return 'Halted the task entirely'
  if (haynesCalled === 'paused') return 'Paused the task for a short time'
  return 'HAYNES called: —'
}

function renderTask() {
  const sq = selectedSquadron() || squadronForFlightId(state.flightId)
  const flight = selectedFlight()
  const task = activeTaskRecord()
  if (!task || !flight || !sq) {
    return renderSchedule()
  }

  const record = state.taskRecord
  const result = normalizeResult(record?.result || cachedResult(task.task))
  const note = findNotetaker(task.task)
  const penaltyOptions = penaltiesForTask(task.task)
  const recordedPenalties = record?.penalties || []
  const studentComments = record?.studentComments || record?.comments || []
  const operationalComments = record?.operationalComments || []
  const recordedInjuries = Array.isArray(record?.injuries) ? record.injuries : []
  const rubric = normalizeRubric(record?.rubric)
  const timerRunning = Boolean(record?.timerStartedAt)
  const timerPaused =
    !timerRunning &&
    typeof record?.timerAccumulatedMs === 'number' &&
    record.timerAccumulatedMs > 0
  const elapsedMs = getTaskElapsedMs(record)
  const canRestart =
    timerRunning || timerPaused || (typeof record?.durationMs === 'number' && record.durationMs > 0)
  const actions = `
    <button type="button" class="btn" data-action="reset">Change class</button>
  `

  return `
    <div class="shell">
      ${topBar(actions)}
      <div class="task-screen">
        <section class="task-section task-section-hero">
          <div class="task-screen-hero">
            <img src="${asset(sq.logo)}" alt="${escapeHtml(sq.name)} logo" />
            <div>
              <span class="eyebrow" style="color:var(--af-gold);font-family:var(--font-display);letter-spacing:.22em;text-transform:uppercase;font-size:.8rem;font-weight:600">Flight ${escapeHtml(flight.displayId)} · ${escapeHtml(task.phaseLabel)} · ${escapeHtml(task.dayLabel)}</span>
              <h1 class="task-title">
                <span class="task-title-code">Task ${escapeHtml(normalizeTaskCode(task.task) || task.task)}</span>
                ${
                  note?.title
                    ? `<span class="task-title-name">${escapeHtml(note.title)}</span>`
                    : ''
                }
              </h1>
              <p class="sub">Order ${task.order ?? '—'} · Auto-saves in this browser</p>
              ${renderTaskLoadoutLine(task.task)}
              ${
                note
                  ? `<button type="button" class="btn btn-resource btn-resource-top" data-open-notetaker="${note.code}">Open TASK Resource</button>`
                  : ''
              }
              ${renderTaskNavButtons()}
            </div>
          </div>
        </section>

        <section class="task-section task-section-center task-timer-sticky" aria-labelledby="task-timer-heading">
          <p class="grade-label" id="task-timer-heading">Task timer</p>
          <div class="timer-readout">
            <button type="button" class="btn-timer-nudge" data-action="nudge-timer" data-delta="-1" aria-label="Decrease timer. Hold to go faster.">−</button>
            <p class="timer-display" id="task-timer-display">${escapeHtml(formatDuration(elapsedMs))}</p>
            <button type="button" class="btn-timer-nudge" data-action="nudge-timer" data-delta="1" aria-label="Increase timer. Hold to go faster.">+</button>
          </div>
          <div class="timer-actions">
            <button type="button" class="btn btn-timer" data-action="start-timer" ${timerRunning ? 'disabled' : ''}>
              ${timerPaused ? 'Resume timer' : 'Start timer'}
            </button>
            <button type="button" class="btn btn-timer btn-timer-pause" data-action="pause-timer" ${timerRunning ? '' : 'disabled'}>
              Pause timer
            </button>
            <button type="button" class="btn btn-timer btn-timer-restart" data-action="restart-timer" ${canRestart ? '' : 'disabled'}>
              Restart timer
            </button>
          </div>
        </section>

        <section class="task-section task-section-center" aria-labelledby="task-result-heading">
          <p class="grade-label" id="task-result-heading">Instructor result</p>
          <p class="grade-current is-${result || 'none'}">${escapeHtml(resultLabel(result))}</p>
          <div class="grade-actions">
            <button type="button" class="btn btn-complete${result === 'complete' ? ' is-selected' : ''}" data-grade="complete">Complete</button>
            <button type="button" class="btn btn-incomplete${result === 'incomplete' ? ' is-selected' : ''}" data-grade="incomplete">Incomplete</button>
          </div>
          <button type="button" class="btn btn-clear" data-grade="clear" ${result || record?.durationMs != null || timerRunning || timerPaused ? '' : 'disabled'}>Clear result</button>
        </section>

        <section class="task-section" aria-labelledby="task-penalties-heading">
          <p class="grade-label" id="task-penalties-heading">Penalties</p>
          <div class="penalty-list" role="list">
            ${
              penaltyOptions.length
                ? penaltyOptions
                    .map(
                      (p, i) => `
              <button type="button" class="penalty-option tone-${escapeHtml(p.tone || 'other')}" data-record-penalty="${i}" role="listitem" title="${escapeHtml(p.detail || p.label)}">
                <span class="penalty-label">${escapeHtml(p.detail || p.label)}</span>
                ${
                  typeof p.seconds === 'number' && p.seconds > 0
                    ? `<span class="penalty-secs">${p.seconds}s</span>`
                    : /incomplete/i.test(p.detail || p.label)
                      ? `<span class="penalty-secs">Incomplete</span>`
                      : ''
                }
              </button>`,
                    )
                    .join('')
                : '<p class="empty-phase">No penalty list found for this task code.</p>'
            }
          </div>
          ${
            recordedPenalties.length
              ? `<ul class="recorded-list">
                  ${recordedPenalties
                    .map((p) => {
                      const secs =
                        typeof p.seconds === 'number' && p.seconds > 0 ? p.seconds : null
                      const displaySecs = secs != null ? penaltyDisplaySeconds(p) : null
                      const justRecorded = p.id && p.id === flashPenaltyId
                      return `<li class="recorded-item recorded-penalty${justRecorded ? ' is-just-recorded' : ''}" data-recorded-penalty="${escapeHtml(p.id || '')}">
                        <div class="recorded-item-main">
                          <strong>Penalty</strong> · ${escapeHtml(p.text)}
                          <span class="recorded-when">${escapeHtml(formatTimerAt(p))}</span>
                        </div>
                        <div class="recorded-item-actions">
                          ${
                            secs != null
                              ? `<span class="penalty-countdown" data-penalty-countdown="${escapeHtml(p.id || '')}" aria-live="polite">${displaySecs}s</span>`
                              : ''
                          }
                          <label class="penalty-switch">
                            <span class="sr-only">Switch penalty</span>
                            <select class="penalty-switch-select" data-switch-penalty="${escapeHtml(p.id || '')}" aria-label="Switch penalty">
                              ${penaltyOptions
                                .map((opt, optIndex) => {
                                  const optText = opt.detail || opt.label
                                  const selected = optText === p.text ? 'selected' : ''
                                  return `<option value="${optIndex}" ${selected}>${escapeHtml(opt.label || opt.detail)}</option>`
                                })
                                .join('')}
                            </select>
                          </label>
                          <button type="button" class="btn-icon-delete" data-delete-penalty="${escapeHtml(p.id || '')}" aria-label="Delete penalty" title="Delete penalty">
                            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                              <path d="M6 7h12M10 7V5h4v2m-6 3v8m4-8v8M7 7l1 12h8l1-12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
                            </svg>
                          </button>
                        </div>
                      </li>`
                    })
                    .join('')}
                </ul>
                <button type="button" class="btn btn-clear btn-clear-list" data-action="clear-penalties">Clear penalties</button>`
              : ''
          }
        </section>

        ${renderRubric(rubric)}

        ${renderCommentSection('student', 'Student Related Comments', 'Add a student-related comment', studentComments)}
        ${renderCommentSection('operational', 'Operational/Equipment Comments', 'Add an operational or equipment comment', operationalComments)}

        <section class="task-section" aria-labelledby="task-injury-heading">
          <p class="grade-label" id="task-injury-heading">Injury</p>
          <button type="button" class="btn btn-injury" data-action="open-injury">Injury</button>
          ${
            recordedInjuries.length
              ? `<details class="comments-dropdown injuries-dropdown" data-injuries-dropdown>
                  <summary class="comments-dropdown-toggle">
                    Recorded injuries (${recordedInjuries.length})
                  </summary>
                  <div class="comments-dropdown-body">
                    <ul class="recorded-list recorded-comments">
                      ${recordedInjuries
                        .map(
                          (inj, i) => `<li class="recorded-item recorded-comment" data-recorded-injury="${escapeHtml(inj.id || '')}">
                            <div class="recorded-item-main">
                              <strong>Injury ${i + 1}</strong> · ${escapeHtml(injurySeverityLabel(inj.severity))}${
                                inj.studentName
                                  ? ` · <em class="comment-student-tag">${escapeHtml(inj.studentName)}</em>`
                                  : ''
                              }
                              <p class="recorded-comment-text">${escapeHtml(injuryHaynesLabel(inj.haynesCalled ?? inj.impact))}</p>
                              <p class="recorded-comment-text">${escapeHtml(inj.note || '')}</p>
                              <span class="recorded-when">${escapeHtml(formatTimerAt(inj))}</span>
                            </div>
                            <div class="recorded-item-actions">
                              <button type="button" class="btn-icon-delete" data-delete-injury="${escapeHtml(inj.id || '')}" aria-label="Delete injury" title="Delete injury">
                                <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                                  <path d="M6 7h12M10 7V5h4v2m-6 3v8m4-8v8M7 7l1 12h8l1-12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
                                </svg>
                              </button>
                            </div>
                          </li>`,
                        )
                        .join('')}
                    </ul>
                    <button type="button" class="btn btn-clear btn-clear-list" data-action="clear-injuries">Clear injuries</button>
                  </div>
                </details>`
              : ''
          }
        </section>

        <section class="task-section">
          ${renderTaskNavButtons()}
          ${state.statusMessage ? `<p class="status-message">${escapeHtml(state.statusMessage)}</p>` : ''}
        </section>
      </div>
    </div>
  `
}

function renderRubric(rubric) {
  const marks = normalizeRubric(rubric)
  const headerCells = RUBRIC_LEVELS.map(
    (level) => `<th scope="col">${escapeHtml(level.label)}</th>`,
  ).join('')
  const bodyRows = RUBRIC_CRITERIA.map((criterion) => {
    const selected = marks[criterion.id]
    const cells = RUBRIC_LEVELS.map((level) => {
      const isMarked = selected === level.id
      return `
        <td>
          <button
            type="button"
            class="rubric-cell-btn${isMarked ? ' is-marked' : ''}"
            data-rubric-criterion="${criterion.id}"
            data-rubric-level="${level.id}"
            aria-pressed="${isMarked ? 'true' : 'false'}"
            aria-label="${escapeHtml(criterion.label)} · ${escapeHtml(level.label)}${isMarked ? ' selected' : ''}"
            title="${escapeHtml(criterion.label)} · ${escapeHtml(level.label)}"
          >
            <span class="rubric-mark" aria-hidden="true">${isMarked ? '✓' : '+'}</span>
          </button>
        </td>`
    }).join('')
    return `
      <tr>
        <th scope="row">${escapeHtml(criterion.label)}</th>
        ${cells}
      </tr>`
  }).join('')

  return `
    <section class="task-section" aria-labelledby="task-rubric-heading">
      <p class="grade-label" id="task-rubric-heading">Rubric</p>
      <div class="rubric-scroll">
        <table class="rubric-table">
          <thead>
            <tr>
              <th scope="col" class="rubric-corner"></th>
              ${headerCells}
            </tr>
          </thead>
          <tbody>
            ${bodyRows}
          </tbody>
        </table>
      </div>
      ${
        rubricHasMarks(marks)
          ? `<button type="button" class="btn btn-clear btn-clear-list" data-action="clear-rubric">Clear rubric</button>`
          : ''
      }
    </section>
  `
}

function renderCommentSection(kind, title, placeholder, comments) {
  const headingId = `task-comments-${kind}-heading`
  const list = Array.isArray(comments) ? comments : []
  const task = activeTaskRecord()
  const picker = kind === 'student' ? commentStudentsForTask(task?.task) : { students: [], leaderId: '' }
  const students = picker.students
  const defaultStudentId = picker.leaderId || ''
  const studentPicker =
    kind === 'student'
      ? `<label class="student-comment-picker">
          <span>Student${picker.leaderId ? ' (defaults to leader)' : ' (optional)'}</span>
          <select id="task-comment-student-select" class="student-select">
            <option value="" ${defaultStudentId ? '' : 'selected'}>Whole flight / none</option>
            ${students
              .map(
                (s) =>
                  `<option value="${escapeHtml(s.id)}" ${
                    s.id === defaultStudentId ? 'selected' : ''
                  }>${escapeHtml(s.name)}${s.id === picker.leaderId ? ' (leader)' : ''}</option>`,
              )
              .join('')}
          </select>
        </label>`
      : ''
  const quickComments =
    kind === 'student'
      ? `<div class="quick-comment-list" role="group" aria-label="Quick comments">
          ${QUICK_STUDENT_COMMENTS.map(
            (item, index) => `
            <button type="button" class="quick-comment-btn" data-action="quick-comment" data-quick-index="${index}">
              ${escapeHtml(item.text)}${
                item.hint ? `<span class="quick-comment-hint">${escapeHtml(item.hint)}</span>` : ''
              }
            </button>`,
          ).join('')}
        </div>`
      : ''
  return `
    <section class="task-section" aria-labelledby="${headingId}" data-comment-section="${kind}">
      <p class="grade-label" id="${headingId}">${escapeHtml(title)}</p>
      ${studentPicker}
      ${quickComments}
      <textarea id="task-comment-${kind}" class="comment-input" rows="3" placeholder="${escapeHtml(placeholder)}"></textarea>
      <button type="button" class="btn btn-primary btn-comment-submit" data-action="submit-comment" data-comment-kind="${kind}">Submit comment</button>
      ${
        list.length
          ? `<details class="comments-dropdown" data-comments-dropdown="${kind}">
              <summary class="comments-dropdown-toggle">
                Submitted comments (${list.length})
              </summary>
              <div class="comments-dropdown-body">
                <ul class="recorded-list recorded-comments">
                  ${list
                    .map((c, i) => {
                      const who =
                        kind === 'student'
                          ? c.studentName
                            ? ` · <em class="comment-student-tag">${escapeHtml(c.studentName)}</em>`
                            : ` · <em class="comment-student-tag">Whole flight</em>`
                          : ''
                      return `<li class="recorded-item recorded-comment" data-recorded-comment="${escapeHtml(c.id || '')}">
                        <div class="recorded-item-main">
                          <strong>Comment ${i + 1}</strong>${who}
                          <p class="recorded-comment-text">${escapeHtml(c.text)}</p>
                          <span class="recorded-when">${escapeHtml(formatTimerAt(c))}</span>
                        </div>
                        <div class="recorded-item-actions">
                          <button type="button" class="btn-icon-delete" data-delete-comment="${escapeHtml(c.id || '')}" data-comment-kind="${kind}" aria-label="Delete comment" title="Delete comment">
                            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                              <path d="M6 7h12M10 7V5h4v2m-6 3v8m4-8v8M7 7l1 12h8l1-12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
                            </svg>
                          </button>
                        </div>
                      </li>`
                    })
                    .join('')}
                </ul>
                <button type="button" class="btn btn-clear btn-clear-list" data-action="clear-comments" data-comment-kind="${kind}">Clear comments</button>
              </div>
            </details>`
          : ''
      }
    </section>
  `
}

function renderResourcesList() {
  const version = String(state.resourceVersion || 'A').toUpperCase()
  const items = notetakersForVersion(version)
  const actions = ''
  const cards = items
    .map(
      (item) => `
      <button type="button" class="resource-card" data-open-notetaker="${item.code}">
        <img src="${asset(item.file)}" alt="${escapeHtml(item.code)} ${escapeHtml(item.title)}" loading="lazy" />
        <span class="resource-card-code">${escapeHtml(item.code)}</span>
        <span class="resource-card-title">${escapeHtml(item.title)}</span>
      </button>
    `,
    )
    .join('')

  return `
    <div class="shell">
      ${topBar(actions)}
      <div class="section-head">
        <span class="eyebrow" style="color:var(--af-gold);font-family:var(--font-display);letter-spacing:.22em;text-transform:uppercase;font-size:.8rem;font-weight:600">Resources · TASK Resources</span>
        <h1>Version ${escapeHtml(version)}</h1>
        <p>Select a task image to view the full TASK Resource.</p>
      </div>
      <div class="resource-grid">${cards}</div>
    </div>
  `
}

function openSettings() {
  setState({
    returnStep: rememberReturnStep(),
    step: 'settings',
    menuOpen: false,
    error: '',
  })
}

async function downloadBackupFromSettings() {
  try {
    const result = await downloadAppBackup()
    setState({
      error: '',
      statusMessage: `Backup saved: ${result.filename} (${result.sessionCount} class session${
        result.sessionCount === 1 ? '' : 's'
      }, ${result.taskCount} task${result.taskCount === 1 ? '' : 's'}).`,
    })
  } catch (err) {
    setState({
      error: err.message || 'Could not create backup.',
      statusMessage: '',
    })
  }
}

async function downloadCsvFromSettings() {
  try {
    const result = await downloadSquadronCsv()
    setState({
      error: '',
      statusMessage: `CSV saved: ${result.filename} (${result.squadronCount} squadron tab${
        result.squadronCount === 1 ? '' : 's'
      }, ${result.flightCount} flight${result.flightCount === 1 ? '' : 's'}).`,
    })
  } catch (err) {
    setState({
      error: err.message || 'Could not create CSV.',
      statusMessage: '',
    })
  }
}

function renderSettings() {
  return `
    <div class="shell">
      ${topBar()}
      <div class="section-head">
        <span class="eyebrow" style="color:var(--af-gold);font-family:var(--font-display);letter-spacing:.22em;text-transform:uppercase;font-size:.8rem;font-weight:600">Instructor tools</span>
        <h1>Settings</h1>
        <p>Download all scoring data, restore a backup, or wipe the app.</p>
      </div>
      <div class="settings-list">
        <section class="settings-card">
          <h2>Backup</h2>
          <p>Download backup saves every class matrix, grade, comment, and roster as a JSON file. Download CSV opens in Excel with a tab per squadron and a Comments tab grouped by squadron and flight.</p>
          <button type="button" class="btn btn-primary" data-action="download-backup">
            Download backup
          </button>
          <button type="button" class="btn btn-primary" data-action="download-csv">
            Download CSV
          </button>
          <button type="button" class="btn" data-action="restore-backup">
            Restore backup
          </button>
          <input id="restore-backup-input" class="sr-only" type="file" accept="application/json,.json" tabindex="-1" />
        </section>
        <section class="settings-card settings-card-danger">
          <h2>Reset</h2>
          <p>Wipe matrices, grades, and rosters from every device. This cannot be undone.</p>
          <button type="button" class="btn btn-danger" data-action="reset-all-data">
            Reset all data
          </button>
        </section>
        ${
          state.statusMessage && state.step === 'settings'
            ? `<p class="status-message">${escapeHtml(state.statusMessage)}</p>`
            : ''
        }
        ${state.error ? `<p class="error" role="alert">${escapeHtml(state.error)}</p>` : ''}
      </div>
    </div>
  `
}

async function openStandings() {
  const preferred =
    state.standingsClassId ||
    state.classId ||
    getClassId() ||
    state.sessions[0]?.classId ||
    ''
  setState({
    returnStep: rememberReturnStep(),
    step: 'standings',
    menuOpen: false,
    standingsLoading: true,
    standingsError: '',
    standingsClassId: String(preferred || '').toUpperCase(),
  })
  await refreshStandings(preferred)
}

async function refreshStandings(classId = state.standingsClassId) {
  state.standingsLoading = true
  try {
    if (!state.sessionsLoaded) await refreshClassSessions({ renderHome: false })
    const classes = await loadStandings()
    const classIds = Array.isArray(classes)
      ? classes.map((item) => item.classId)
      : []
    const wanted = String(classId || state.classId || classIds[0] || '').toUpperCase()
    const match = Array.isArray(classes)
      ? classes.find((item) => item.classId === wanted) || classes[0] || { classId: wanted, squadrons: [] }
      : classes
    state.standingsClasses = classIds
    state.standingsClassId = match.classId || wanted
    state.standings = match
    state.standingsLoading = false
    state.standingsError = ''
  } catch (err) {
    state.standingsLoading = false
    state.standingsError = err.message || 'Could not load squadron standings.'
  }
  if (state.step === 'standings') render()
}

function renderStandings() {
  const current = state.standings
  const phase = state.standingsPhase === 'phase1' || state.standingsPhase === 'phase2'
    ? state.standingsPhase
    : 'all'
  const phaseLabel = standingsPhaseLabel(phase)
  const ranked = rankSquadrons(squadronsForStandingsPhase(current, phase))
  const leader = ranked[0] && ranked[0].tasks ? ranked[0] : null
  const classChips = (state.standingsClasses || [])
    .map(
      (id) => `
      <button
        type="button"
        class="standings-chip${id === state.standingsClassId ? ' is-active' : ''}"
        data-action="standings-class"
        data-class-id="${escapeHtml(id)}"
      >${escapeHtml(id)}</button>
    `,
    )
    .join('')
  const phaseTabs = [
    { id: 'phase1', label: 'Phase I' },
    { id: 'phase2', label: 'Phase II' },
    { id: 'all', label: 'All' },
  ]
    .map(
      (tab) => `
      <button
        type="button"
        role="tab"
        class="standings-tab${tab.id === phase ? ' is-active' : ''}"
        data-action="standings-phase"
        data-phase="${tab.id}"
        aria-selected="${tab.id === phase ? 'true' : 'false'}"
      >${tab.label}</button>
    `,
    )
    .join('')

  const chartRows = ranked
    .map((sq, index) => {
      return `
        <div class="standings-chart-row">
          <div class="standings-chart-label">
            <span class="standings-rank">#${index + 1}</span>
            <img src="${asset(sq.logo)}" alt="" />
            <span>${escapeHtml(sq.name)}</span>
          </div>
          <div class="standings-chart-track" aria-hidden="true">
            <span class="standings-chart-fill" style="width:${sq.completePct}%;background:${sq.accent}"></span>
          </div>
          <div class="standings-chart-pct">${formatPct(sq.completePct)}</div>
        </div>
      `
    })
    .join('')

  const cards = ranked
    .map((sq, index) => {
      const completeWidth = sq.completePct
      const incompleteWidth = sq.incompletePct
      const remainingWidth = Math.max(0, 100 - completeWidth - incompleteWidth)
      return `
        <article class="standings-card${leader && leader.id === sq.id ? ' is-leader' : ''}">
          <header class="standings-card-head">
            <img src="${asset(sq.logo)}" alt="${escapeHtml(sq.name)} squadron logo" />
            <div>
              <p class="standings-card-rank">${index === 0 && leader ? 'Leading' : `Rank ${index + 1}`}</p>
              <h2>${escapeHtml(sq.name)}</h2>
              <p class="standings-card-unit">${escapeHtml(sq.unit)} · ${sq.flights} flight${sq.flights === 1 ? '' : 's'}</p>
            </div>
            <p class="standings-card-pct">${formatPct(sq.completePct)}</p>
          </header>
          <div class="standings-stack" role="img" aria-label="${escapeHtml(sq.name)} ${formatPct(sq.completePct)} complete, ${formatPct(sq.incompletePct)} incomplete">
            <span class="is-complete" style="width:${completeWidth}%"></span>
            <span class="is-incomplete" style="width:${incompleteWidth}%"></span>
            <span class="is-remaining" style="width:${remainingWidth}%"></span>
          </div>
          <dl class="standings-stats">
            <div><dt>Complete</dt><dd>${sq.complete} · ${formatPct(sq.completePct)}</dd></div>
            <div><dt>Incomplete</dt><dd>${sq.incomplete} · ${formatPct(sq.incompletePct)}</dd></div>
            <div><dt>Remaining</dt><dd>${sq.remaining} · ${formatPct(sq.remainingPct)}</dd></div>
          </dl>
        </article>
      `
    })
    .join('')

  const body = state.standingsLoading
    ? `<div class="upload-zone upload-zone-static"><h2>Loading standings…</h2><p>Pulling complete and incomplete results for each squadron.</p></div>`
    : state.standingsError
      ? `<p class="error" role="alert">${escapeHtml(state.standingsError)}</p>`
      : ranked.length
        ? `
          ${
            leader
              ? `<div class="standings-leader">
                  <img src="${asset(leader.logo)}" alt="" />
                  <div>
                    <p class="eyebrow" style="color:var(--af-gold);font-family:var(--font-display);letter-spacing:.22em;text-transform:uppercase;font-size:.8rem;font-weight:600">Best complete rate</p>
                    <h2>${escapeHtml(leader.name)} leading</h2>
                    <p>${formatPct(leader.completePct)} complete · ${leader.complete} of ${leader.tasks} ${phaseLabel} tasks · ${leader.incomplete} incomplete</p>
                  </div>
                </div>`
              : ''
          }
          <section class="standings-chart-panel">
            <h3>${phaseLabel} complete rate</h3>
            <div class="standings-chart">${chartRows}</div>
            <p class="standings-legend">
              <span class="is-complete">Complete</span>
              <span class="is-incomplete">Incomplete</span>
              <span class="is-remaining">Not yet graded</span>
            </p>
          </section>
          <div class="standings-grid">${cards}</div>
        `
        : `<div class="upload-zone upload-zone-static"><h2>No squadron data yet</h2><p>Load a Data Entry Matrix for this class. Standings fill in as instructors grade tasks.</p></div>`

  return `
    <div class="shell">
      ${topBar()}
      <div class="section-head">
        <span class="eyebrow" style="color:var(--af-gold);font-family:var(--font-display);letter-spacing:.22em;text-transform:uppercase;font-size:.8rem;font-weight:600">Live standings</span>
        <h1>Squadron graph</h1>
        <p>Compare complete and incomplete rates across squadrons for Phase I, Phase II, or both days. Highest percent complete is leading.</p>
      </div>
      ${classChips ? `<div class="standings-chips">${classChips}</div>` : ''}
      <div class="standings-tabs" role="tablist" aria-label="Standings phase">
        ${phaseTabs}
      </div>
      ${body}
    </div>
  `
}

function renderResourcesView() {
  const note = findNotetaker(state.resourceCode)
  if (!note) return renderResourcesList()
  const backLabel = resourcesBackLabel()
  const actions = ''
  return `
    <div class="shell">
      ${topBar(actions)}
      <div class="section-head">
        <span class="eyebrow" style="color:var(--af-gold);font-family:var(--font-display);letter-spacing:.22em;text-transform:uppercase;font-size:.8rem;font-weight:600">Version ${escapeHtml(note.code.slice(-1))} TASK Resource</span>
        <h1>${escapeHtml(note.code)} · ${escapeHtml(note.title)}</h1>
      </div>
      <div class="resource-view-actions">
        <button type="button" class="btn btn-primary btn-back-scoring" data-action="close-resources">${escapeHtml(backLabel)}</button>
      </div>
      <figure class="resource-viewer">
        <img src="${asset(note.file)}" alt="${escapeHtml(note.code)} ${escapeHtml(note.title)}" />
      </figure>
    </div>
  `
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function scheduleTaskOptions() {
  const flight = selectedFlight()
  if (!flight) return []
  const rows = []
  for (const phase of ['phase1', 'phase2']) {
    const list = flight[phase] || []
    list.forEach((t, index) => {
      const code = normalizeTaskCode(t.task) || t.task
      const note = findNotetaker(t.task)
      const phaseLabel = phase === 'phase1' ? 'Phase I' : 'Phase II'
      rows.push({
        key: `${phase}:${index}`,
        phase,
        index,
        code,
        label: `${phaseLabel} · Order ${t.order ?? '—'} · ${code}${note?.title ? ` · ${note.title}` : ''}`,
      })
    })
  }
  return rows
}

function nextScheduledTask() {
  const options = scheduleTaskOptions()
  const current = activeTaskRecord()
  if (!current || !options.length) return null
  const i = options.findIndex(
    (t) => t.phase === current.phase && t.index === current.index,
  )
  if (i < 0 || i >= options.length - 1) return null
  return options[i + 1]
}

function renderTaskNavButtons() {
  const next = nextScheduledTask()
  return `
    <div class="task-nav-actions">
      <button type="button" class="btn btn-return-schedule" data-action="return-to-schedule">
        Return to schedule
      </button>
      <button type="button" class="btn btn-primary btn-next-task" data-action="next-task" ${
        next ? '' : 'disabled'
      } title="${next ? `Open ${next.code}` : 'This is the last planned task'}">
        Next task
      </button>
    </div>
  `
}

function expandLoadoutDrafts(drafts) {
  const expanded = []
  for (const item of Array.isArray(drafts) ? drafts : []) {
    const codes = [
      ...new Set(
        (Array.isArray(item.taskCodes) && item.taskCodes.length
          ? item.taskCodes
          : [item.taskCode]
        )
          .map((code) => String(code || '').trim().toUpperCase())
          .filter(Boolean),
      ),
    ]
    codes.forEach((code, i) => {
      expanded.push({
        id: i === 0 ? item.id || crypto.randomUUID() : crypto.randomUUID(),
        taskCode: code,
        taskCodes: [code],
        studentIds: Array.isArray(item.studentIds) ? [...item.studentIds] : [],
        leaderId: item.leaderId || '',
      })
    })
  }
  return expanded
}

function replaceScheduledTask(phase, index, newCode) {
  const flight = selectedFlight()
  if (!flight) throw new Error('No flight selected.')
  const list = flight[phase]
  if (!list?.[index]) throw new Error('Could not find that scheduled task.')
  const code = normalizeTaskCode(newCode) || String(newCode || '').trim().toUpperCase()
  if (!code) throw new Error('Choose a replacement task.')
  const note = findNotetaker(code)
  list[index] = {
    ...list[index],
    task: code,
  }
  saveLastSession()
  return { code, title: note?.title || '' }
}

function renderModal() {
  const modal = state.modal
  if (!modal) return ''

  if (modal.type === 'task-change') {
    const scheduled = scheduleTaskOptions()
    const catalog = allTaskCatalog()
    const step = modal.step || 'pick-current'
    const from = scheduled.find((t) => t.key === modal.fromKey)
    return `
      <div class="modal-backdrop" data-action="close-modal" role="presentation">
        <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-task-change-title" data-stop-modal>
          <h2 id="modal-task-change-title">Task change</h2>
          ${
            step === 'pick-current'
              ? `<p class="modal-lead">Select the scheduled task to replace.</p>
                 <label class="modal-field">
                   <span>Current task</span>
                   <select id="modal-task-from" class="modal-select">
                     <option value="">Select a task…</option>
                     ${scheduled
                       .map(
                         (t) =>
                           `<option value="${escapeHtml(t.key)}" ${modal.fromKey === t.key ? 'selected' : ''}>${escapeHtml(t.label)}</option>`,
                       )
                       .join('')}
                   </select>
                 </label>
                 <div class="modal-actions">
                   <button type="button" class="btn" data-action="close-modal">Cancel</button>
                   <button type="button" class="btn btn-primary" data-action="task-change-next">Next</button>
                 </div>`
              : `<p class="modal-lead">Replace <strong>${escapeHtml(from?.label || 'selected task')}</strong> with:</p>
                 <label class="modal-field">
                   <span>New task</span>
                   <select id="modal-task-to" class="modal-select">
                     <option value="">Select replacement…</option>
                     ${catalog
                       .map(
                         (t) =>
                           `<option value="${escapeHtml(t.code)}" ${modal.toCode === t.code ? 'selected' : ''}>${escapeHtml(t.label)}</option>`,
                       )
                       .join('')}
                   </select>
                 </label>
                 <div class="modal-actions">
                   <button type="button" class="btn" data-action="task-change-back">Back</button>
                   <button type="button" class="btn btn-primary" data-action="task-change-finish">Finish</button>
                 </div>`
          }
          ${modal.error ? `<p class="modal-error">${escapeHtml(modal.error)}</p>` : ''}
        </div>
      </div>`
  }

  if (modal.type === 'students') {
    const names = Array.isArray(modal.names) && modal.names.length ? modal.names : ['']
    const studentIds = Array.isArray(modal.studentIds) ? modal.studentIds : []
    const loadouts =
      Array.isArray(modal.loadouts) && modal.loadouts.length ? modal.loadouts : []
    const scheduled = scheduleTaskOptions()
    const draftStudents = names.map((name, i) => {
      const trimmed = String(name || '').trim()
      return {
        id: studentIds[i] || `draft-${i}`,
        name: trimmed || `Student ${i + 1}`,
        blank: !trimmed,
      }
    })
    return `
      <div class="modal-backdrop" data-action="close-modal" role="presentation">
        <div class="modal-card modal-card-wide" role="dialog" aria-modal="true" aria-labelledby="modal-students-title" data-stop-modal>
          <h2 id="modal-students-title">Student names &amp; loadouts</h2>
          <p class="modal-lead">Add the flight roster, then group students by task and mark a leader. You can edit this anytime.</p>
          <div class="student-name-list" id="student-name-list">
            ${names
              .map(
                (name, i) => `
              <div class="student-name-row">
                <label class="modal-field student-name-field">
                  <span>Student ${i + 1}</span>
                  <input type="text" class="modal-input student-name-input" data-student-index="${i}" data-student-id="${escapeHtml(studentIds[i] || '')}" value="${escapeHtml(name)}" placeholder="Student name" autocomplete="name" />
                </label>
                <button type="button" class="btn-icon-delete" data-action="remove-student-row" data-student-index="${i}" aria-label="Delete student ${i + 1}" title="Delete student">
                  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                    <path d="M6 7h12M10 7V5h4v2m-6 3v8m4-8v8M7 7l1 12h8l1-12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
                  </svg>
                </button>
              </div>`,
              )
              .join('')}
          </div>
          <div class="student-name-tools">
            <button type="button" class="btn-add-student" data-action="add-student-row" aria-label="Add another student" title="Add student">
              <span aria-hidden="true">+</span>
            </button>
            <button type="button" class="btn btn-clear" data-action="clear-student-names">Clear all</button>
          </div>
          <h3 class="loadout-heading">Task loadouts</h3>
          <p class="modal-lead">Assign a student group to one or more tasks. Checking several tasks copies this group to each of them so you can set a different leader per task.</p>
          <div class="loadout-list">
            ${
              loadouts.length
                ? loadouts
                    .map((item, loadoutIndex) => {
                      const chosen = new Set(item.studentIds || [])
                      const selectedTasks = new Set(
                        (Array.isArray(item.taskCodes) && item.taskCodes.length
                          ? item.taskCodes
                          : [item.taskCode]
                        )
                          .map((code) => String(code || '').trim().toUpperCase())
                          .filter(Boolean),
                      )
                      return `
                      <article class="loadout-card" data-loadout-card data-loadout-id="${escapeHtml(item.id || '')}">
                        <div class="loadout-card-head">
                          <p class="loadout-card-title">Loadout ${loadoutIndex + 1}</p>
                          <button type="button" class="btn btn-clear" data-action="remove-loadout" data-loadout-index="${loadoutIndex}">Remove</button>
                        </div>
                        <fieldset class="modal-fieldset">
                          <legend>Tasks for this group</legend>
                          <div class="loadout-task-grid">
                            ${scheduled
                              .map(
                                (t) => `
                              <label class="choice-option">
                                <input type="checkbox" data-loadout-task value="${escapeHtml(t.code)}" ${
                                  selectedTasks.has(t.code) ? 'checked' : ''
                                } />
                                <span>${escapeHtml(t.label)}</span>
                              </label>`,
                              )
                              .join('') || '<p class="modal-lead">No scheduled tasks yet.</p>'}
                          </div>
                          <button type="button" class="btn btn-split-loadout" data-action="split-loadout" data-loadout-index="${loadoutIndex}">
                            Split into separate loadouts
                          </button>
                        </fieldset>
                        <fieldset class="modal-fieldset">
                          <legend>Students in this group</legend>
                          <div class="loadout-student-grid">
                            ${draftStudents
                              .filter((s) => !s.blank)
                              .map(
                                (s) => `
                              <label class="choice-option">
                                <input type="checkbox" data-loadout-student value="${escapeHtml(s.id)}" ${
                                  chosen.has(s.id) ? 'checked' : ''
                                } />
                                <span>${escapeHtml(s.name)}</span>
                              </label>`,
                              )
                              .join('') || '<p class="modal-lead">Add student names above first.</p>'}
                          </div>
                        </fieldset>
                        <label class="modal-field">
                          <span>Leader</span>
                          <select class="modal-select" data-loadout-leader>
                            <option value="">Select leader…</option>
                            ${draftStudents
                              .filter((s) => !s.blank && chosen.has(s.id))
                              .map(
                                (s) =>
                                  `<option value="${escapeHtml(s.id)}" ${
                                    s.id === item.leaderId ? 'selected' : ''
                                  }>${escapeHtml(s.name)}</option>`,
                              )
                              .join('')}
                          </select>
                          <span class="quick-comment-hint">If several tasks are checked, this leader is copied to each until you split and change them.</span>
                        </label>
                      </article>`
                    })
                    .join('')
                : `<p class="modal-lead">No loadouts yet. Add one after the roster names are in.</p>`
            }
          </div>
          <button type="button" class="btn" data-action="add-loadout">Add loadout</button>
          <div class="modal-actions">
            <button type="button" class="btn" data-action="close-modal">Cancel</button>
            <button type="button" class="btn btn-primary" data-action="finish-student-names">Finish</button>
          </div>
          ${modal.error ? `<p class="modal-error">${escapeHtml(modal.error)}</p>` : ''}
        </div>
      </div>`
  }

  if (modal.type === 'injury') {
    const severity = modal.severity || ''
    const haynesCalled = modal.haynesCalled || ''
    const note = modal.note || ''
    const studentId = modal.studentId || ''
    const students = currentFlightStudents()
    const scheduled = scheduleTaskOptions()
    const currentTask = activeTaskRecord()
    const selectedTaskCode =
      modal.taskCode ||
      normalizeTaskCode(currentTask?.task) ||
      currentTask?.task ||
      ''
    return `
      <div class="modal-backdrop" data-action="close-modal" role="presentation">
        <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-injury-title" data-stop-modal>
          <h2 id="modal-injury-title">Record injury</h2>
          <p class="modal-lead">Log a minor or major injury for a scheduled task.</p>

          <label class="modal-field">
            <span>Task where injury occurred</span>
            <select id="modal-injury-task" class="modal-select">
              <option value="">Select a task…</option>
              ${scheduled
                .map(
                  (t) =>
                    `<option value="${escapeHtml(t.code)}" ${
                      String(selectedTaskCode).toUpperCase() === String(t.code).toUpperCase()
                        ? 'selected'
                        : ''
                    }>${escapeHtml(t.label)}</option>`,
                )
                .join('')}
            </select>
          </label>

          <label class="modal-field">
            <span>Student (optional)</span>
            <select id="modal-injury-student" class="modal-select">
              <option value="">None / not specified</option>
              ${students
                .map(
                  (s) =>
                    `<option value="${escapeHtml(s.id)}" ${studentId === s.id ? 'selected' : ''}>${escapeHtml(s.name)}</option>`,
                )
                .join('')}
            </select>
          </label>
          ${
            students.length
              ? ''
              : `<p class="modal-lead">No student names entered yet. Use Enter Student Names on the schedule if you want to tag a student.</p>`
          }

          <fieldset class="modal-fieldset">
            <legend>Severity</legend>
            <div class="choice-grid">
              <label class="choice-option">
                <input type="radio" name="injury-severity" value="minor" ${severity === 'minor' ? 'checked' : ''} />
                <span>Minor injury</span>
              </label>
              <label class="choice-option">
                <input type="radio" name="injury-severity" value="major" ${severity === 'major' ? 'checked' : ''} />
                <span>Major injury</span>
              </label>
            </div>
          </fieldset>

          <fieldset class="modal-fieldset">
            <legend>Was HAYNES called?</legend>
            <div class="choice-grid">
              <label class="choice-option">
                <input type="radio" name="injury-haynes" value="yes" ${haynesCalled === 'yes' ? 'checked' : ''} />
                <span>Yes</span>
              </label>
              <label class="choice-option">
                <input type="radio" name="injury-haynes" value="no" ${haynesCalled === 'no' ? 'checked' : ''} />
                <span>No</span>
              </label>
            </div>
          </fieldset>

          <label class="modal-field">
            <span>Injury type / notes (or Other)</span>
            <textarea id="modal-injury-note" class="modal-input modal-textarea" rows="3" placeholder="Describe the injury type, or enter Other…">${escapeHtml(note)}</textarea>
          </label>

          <div class="modal-actions">
            <button type="button" class="btn" data-action="close-modal">Cancel</button>
            <button type="button" class="btn btn-primary" data-action="finish-injury">Save injury</button>
          </div>
          ${modal.error ? `<p class="modal-error">${escapeHtml(modal.error)}</p>` : ''}
        </div>
      </div>`
  }

  if (modal.type === 'save-pdf') {
    return `
      <div class="modal-backdrop" data-action="close-modal" role="presentation">
        <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-save-pdf-title" data-stop-modal>
          <h2 id="modal-save-pdf-title">${escapeHtml(modal.phase || 'Phase')} PDF is ready</h2>
          <p class="modal-lead">Tap Save to this device, then choose <strong>Save to Files</strong> so the PDF stays on the iPad instead of opening in the browser.</p>
          <p class="modal-lead">${escapeHtml(modal.filename || 'ProjectX.pdf')}</p>
          <div class="modal-actions">
            <button type="button" class="btn" data-action="close-modal">Cancel</button>
            <button type="button" class="btn btn-primary" data-action="save-phase-pdf">Save to this device</button>
          </div>
          ${modal.error ? `<p class="modal-error">${escapeHtml(modal.error)}</p>` : ''}
        </div>
      </div>`
  }

  return ''
}

function closeModal() {
  pendingPhasePdf = null
  setState({ modal: null })
}

function openTaskChangeModal() {
  setState({
    modal: { type: 'task-change', step: 'pick-current', fromKey: '', toCode: '', error: '' },
  })
}

function openStudentNamesModal() {
  const existing = currentFlightStudents()
  setState({
    modal: {
      type: 'students',
      names: existing.length ? existing.map((s) => s.name) : [''],
      studentIds: existing.length ? existing.map((s) => s.id) : [crypto.randomUUID()],
      loadouts: currentFlightLoadouts(),
      error: '',
    },
  })
}

function readLoadoutDrafts() {
  return [...app.querySelectorAll('[data-loadout-card]')].map((card) => {
    const taskCodes = [...card.querySelectorAll('[data-loadout-task]:checked')]
      .map((el) => String(el.value || '').trim().toUpperCase())
      .filter(Boolean)
    return {
      id: card.dataset.loadoutId || crypto.randomUUID(),
      taskCode: taskCodes[0] || '',
      taskCodes,
      studentIds: [...card.querySelectorAll('[data-loadout-student]:checked')].map((el) =>
        String(el.value),
      ),
      leaderId: String(card.querySelector('[data-loadout-leader]')?.value || ''),
    }
  })
}

function readStudentIdInputs() {
  return [...app.querySelectorAll('.student-name-input')].map(
    (el) => el.dataset.studentId || crypto.randomUUID(),
  )
}

function snapshotStudentModal(extra = {}) {
  const names = readStudentNameInputs()
  const studentIds = readStudentIdInputs()
  while (studentIds.length < names.length) studentIds.push(crypto.randomUUID())
  return {
    ...state.modal,
    names,
    studentIds,
    loadouts: readLoadoutDrafts(),
    error: '',
    ...extra,
  }
}

function openInjuryModal() {
  const current = activeTaskRecord()
  setState({
    modal: {
      type: 'injury',
      taskCode: normalizeTaskCode(current?.task) || current?.task || '',
      severity: '',
      haynesCalled: '',
      studentId: '',
      note: '',
      error: '',
    },
  })
}

function readStudentNameInputs() {
  return [...app.querySelectorAll('.student-name-input')].map((el) => el.value || '')
}

function bindModal() {
  if (!state.modal) return

  app.querySelectorAll('[data-action="close-modal"]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (el.classList.contains('modal-backdrop') && e.target !== el) return
      closeModal()
    })
  })
  app.querySelectorAll('[data-stop-modal]').forEach((el) => {
    el.addEventListener('click', (e) => e.stopPropagation())
  })
  app.querySelectorAll('[data-action="save-phase-pdf"]').forEach((el) => {
    el.addEventListener('click', () => {
      void savePendingPhasePdf()
    })
  })

  app.querySelectorAll('[data-action="task-change-next"]').forEach((el) => {
    el.addEventListener('click', () => {
      const fromKey = app.querySelector('#modal-task-from')?.value || ''
      if (!fromKey) {
        setState({ modal: { ...state.modal, error: 'Select a task to replace.' } })
        return
      }
      setState({
        modal: {
          ...state.modal,
          step: 'pick-replacement',
          fromKey,
          error: '',
        },
      })
    })
  })

  app.querySelectorAll('[data-action="task-change-back"]').forEach((el) => {
    el.addEventListener('click', () => {
      setState({
        modal: {
          ...state.modal,
          step: 'pick-current',
          toCode: '',
          error: '',
        },
      })
    })
  })

  app.querySelectorAll('[data-action="task-change-finish"]').forEach((el) => {
    el.addEventListener('click', () => {
      const toCode = app.querySelector('#modal-task-to')?.value || ''
      const fromKey = state.modal?.fromKey || ''
      if (!toCode) {
        setState({ modal: { ...state.modal, error: 'Select a replacement task.' } })
        return
      }
      const [phase, indexRaw] = String(fromKey).split(':')
      const index = Number(indexRaw)
      try {
        const replaced = replaceScheduledTask(phase, index, toCode)
        setState({
          modal: null,
          statusMessage: `Replaced scheduled task with ${replaced.code}${replaced.title ? ` · ${replaced.title}` : ''}`,
          recordCache: { ...state.recordCache },
        })
      } catch (err) {
        setState({
          modal: { ...state.modal, error: err.message || 'Could not change task.' },
        })
      }
    })
  })

  app.querySelectorAll('[data-action="add-student-row"]').forEach((el) => {
    el.addEventListener('click', () => {
      const names = readStudentNameInputs()
      const studentIds = readStudentIdInputs()
      names.push('')
      studentIds.push(crypto.randomUUID())
      setState({ modal: snapshotStudentModal({ names, studentIds }) })
      requestAnimationFrame(() => {
        const inputs = app.querySelectorAll('.student-name-input')
        const last = inputs[inputs.length - 1]
        if (last) last.focus()
      })
    })
  })

  app.querySelectorAll('[data-action="remove-student-row"]').forEach((el) => {
    el.addEventListener('click', () => {
      const index = Number(el.dataset.studentIndex)
      const names = readStudentNameInputs()
      const studentIds = readStudentIdInputs()
      if (Number.isNaN(index) || index < 0 || index >= names.length) return
      names.splice(index, 1)
      studentIds.splice(index, 1)
      setState({
        modal: snapshotStudentModal({
          names: names.length ? names : [''],
          studentIds: studentIds.length ? studentIds : [crypto.randomUUID()],
        }),
      })
    })
  })

  app.querySelectorAll('[data-action="clear-student-names"]').forEach((el) => {
    el.addEventListener('click', () => {
      setState({
        modal: snapshotStudentModal({
          names: [''],
          studentIds: [crypto.randomUUID()],
          loadouts: [],
        }),
      })
      requestAnimationFrame(() => {
        const first = app.querySelector('.student-name-input')
        if (first) first.focus()
      })
    })
  })

  app.querySelectorAll('[data-action="add-loadout"]').forEach((el) => {
    el.addEventListener('click', () => {
      const loadouts = readLoadoutDrafts()
      loadouts.push({
        id: crypto.randomUUID(),
        taskCode: '',
        taskCodes: [],
        studentIds: [],
        leaderId: '',
      })
      setState({ modal: snapshotStudentModal({ loadouts }) })
    })
  })

  app.querySelectorAll('[data-action="remove-loadout"]').forEach((el) => {
    el.addEventListener('click', () => {
      const index = Number(el.dataset.loadoutIndex)
      const loadouts = readLoadoutDrafts()
      if (Number.isNaN(index) || index < 0 || index >= loadouts.length) return
      loadouts.splice(index, 1)
      setState({ modal: snapshotStudentModal({ loadouts }) })
    })
  })

  app.querySelectorAll('[data-action="split-loadout"]').forEach((el) => {
    el.addEventListener('click', () => {
      const index = Number(el.dataset.loadoutIndex)
      const loadouts = readLoadoutDrafts()
      const item = loadouts[index]
      const codes = item?.taskCodes || []
      if (Number.isNaN(index) || !item) return
      if (codes.length < 2) {
        setState({
          modal: {
            ...snapshotStudentModal({ loadouts }),
            error: 'Check two or more tasks on this group, then split to edit each leader.',
          },
        })
        return
      }
      const expanded = expandLoadoutDrafts([item])
      loadouts.splice(index, 1, ...expanded)
      setState({
        modal: snapshotStudentModal({ loadouts, error: '' }),
      })
    })
  })

  app.querySelectorAll('[data-loadout-card]').forEach((card) => {
    card.querySelectorAll('[data-loadout-student]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const select = card.querySelector('[data-loadout-leader]')
        if (!select) return
        const kept = select.value
        const checked = [...card.querySelectorAll('[data-loadout-student]:checked')]
        select.innerHTML =
          `<option value="">Select leader…</option>` +
          checked
            .map((input) => {
              const name =
                input.closest('label')?.querySelector('span')?.textContent || input.value
              const selected = input.value === kept ? 'selected' : ''
              return `<option value="${escapeHtml(input.value)}" ${selected}>${escapeHtml(name)}</option>`
            })
            .join('')
        if (![...select.options].some((opt) => opt.value === kept)) select.value = ''
      })
    })
  })

  app.querySelectorAll('[data-action="finish-student-names"]').forEach((el) => {
    el.addEventListener('click', () => {
      void (async () => {
        const classId = requireClassId()
        if (!classId) {
          setState({
            modal: { ...state.modal, error: 'Set a class profile before saving student names.' },
          })
          return
        }
        const nameInputs = [...app.querySelectorAll('.student-name-input')]
        const students = nameInputs
          .map((el) => ({
            id: el.dataset.studentId || crypto.randomUUID(),
            name: String(el.value || '').trim(),
          }))
          .filter((s) => s.name)
        const keepIds = new Set(students.map((s) => s.id))
        const loadouts = expandLoadoutDrafts(readLoadoutDrafts())
          .filter((item) => item.taskCode)
          .map((item) => {
            const studentIds = item.studentIds.filter((id) => keepIds.has(id))
            return {
              id: item.id,
              taskCode: item.taskCode,
              studentIds,
              leaderId: studentIds.includes(item.leaderId) ? item.leaderId : '',
            }
          })
        const taskCodes = loadouts.map((item) => item.taskCode)
        if (new Set(taskCodes).size !== taskCodes.length) {
          setState({
            modal: {
              ...snapshotStudentModal({ loadouts: readLoadoutDrafts() }),
              error: 'Each task can only have one loadout. Uncheck the duplicate task or split the groups first.',
            },
          })
          return
        }
        try {
          await setFlightRoster(classId, state.flightId, { students, loadouts })
          state.classId = classId
          setState({
            modal: null,
            statusMessage:
              students.length === 0
                ? 'Cleared student names for this flight.'
                : `Saved ${students.length} student${students.length === 1 ? '' : 's'}${
                    loadouts.length
                      ? ` and ${loadouts.length} loadout${loadouts.length === 1 ? '' : 's'}`
                      : ''
                  } for this flight.`,
          })
        } catch (err) {
          setState({
            modal: { ...state.modal, error: err.message || 'Could not save student names.' },
          })
        }
      })()
    })
  })

  app.querySelectorAll('[data-action="finish-injury"]').forEach((el) => {
    el.addEventListener('click', () => {
      void finishInjuryFromModal()
    })
  })
}

async function finishInjuryFromModal() {
  const currentTask = activeTaskRecord()
  const classId = requireClassId()
  if (!classId) {
    setState({
      modal: { ...state.modal, error: 'Set a class profile before recording an injury.' },
    })
    return
  }
  const taskCode = app.querySelector('#modal-injury-task')?.value || ''
  const severity = app.querySelector('input[name="injury-severity"]:checked')?.value || ''
  const haynesCalled = app.querySelector('input[name="injury-haynes"]:checked')?.value || ''
  const note = app.querySelector('#modal-injury-note')?.value || ''
  const studentId = app.querySelector('#modal-injury-student')?.value || ''
  const student = studentId
    ? currentFlightStudents().find((s) => s.id === studentId)
    : null
  if (!taskCode) {
    setState({
      modal: {
        ...state.modal,
        severity,
        haynesCalled,
        studentId,
        note,
        taskCode: '',
        error: 'Select the task where the injury occurred.',
      },
    })
    return
  }
  try {
    const record = await addTaskInjury(classId, state.flightId, taskCode, {
      severity,
      haynesCalled,
      note,
      ...(student ? { studentId: student.id, studentName: student.name } : {}),
    })
    state.recordCache[cacheKey(taskCode)] = record
    state.classId = classId
    const currentCode = normalizeTaskCode(currentTask?.task) || currentTask?.task || ''
    if (
      currentTask &&
      String(currentCode).toUpperCase() === String(taskCode).toUpperCase()
    ) {
      state.taskRecord = record
    }
    const who = student ? ` · ${student.name}` : ''
    setState({
      modal: null,
      statusMessage: `${injurySeverityLabel(severity)} recorded for ${taskCode}${who}`,
    })
  } catch (err) {
    setState({
      modal: {
        ...state.modal,
        severity,
        haynesCalled,
        studentId,
        note,
        taskCode,
        error: err.message || 'Could not save injury.',
      },
    })
  }
}

function bindChrome() {
  app.querySelectorAll('[data-action="toggle-menu"]').forEach((el) => {
    el.addEventListener('click', () => setState({ menuOpen: !state.menuOpen }))
  })
  app.querySelectorAll('[data-action="close-menu"]').forEach((el) => {
    el.addEventListener('click', () => setState({ menuOpen: false }))
  })
  app.querySelectorAll('[data-action="toggle-theme"]').forEach((el) => {
    el.addEventListener('click', () => {
      const next = toggleTheme()
      setState({
        statusMessage: next === 'light' ? 'Light mode on' : 'Dark mode on',
      })
    })
  })
  app.querySelectorAll('[data-resource-version]').forEach((el) => {
    el.addEventListener('click', () => openResources(el.dataset.resourceVersion))
  })
  app.querySelectorAll('[data-action="close-resources"]').forEach((el) => {
    el.addEventListener('click', closeResources)
  })
  app.querySelectorAll('[data-action="back-resources-list"]').forEach((el) => {
    el.addEventListener('click', () =>
      setState({ step: 'resources-list', resourceCode: null, menuOpen: false }),
    )
  })
  app.querySelectorAll('[data-action="choose-class"]').forEach((el) => {
    el.addEventListener('click', () => {
      resetToUpload()
    })
  })
  app.querySelectorAll('[data-action="reset-all-data"]').forEach((el) => {
    el.addEventListener('click', () => {
      void handleResetAllData()
    })
  })
  app.querySelectorAll('[data-action="load-matrix"]').forEach((el) => {
    el.addEventListener('click', () => {
      const input = app.querySelector('#matrix-upload-input')
      if (!input) return
      input.value = ''
      input.click()
    })
  })
  const matrixInput = app.querySelector('#matrix-upload-input')
  if (matrixInput) {
    matrixInput.addEventListener('change', () => {
      const file = matrixInput.files?.[0]
      if (!file) return
      void handleMatrixUpload(file)
    })
  }
  app.querySelectorAll('[data-action="select-class"]').forEach((el) => {
    el.addEventListener('click', () => {
      void selectClassSession(el.dataset.classId, el.dataset.groupKey || '')
    })
  })
  app.querySelectorAll('[data-action="select-squadron-matrix"]').forEach((el) => {
    el.addEventListener('click', () => {
      void selectClassSession(
        el.dataset.classId,
        el.dataset.groupKey || '',
        el.dataset.squadronId || '',
      )
    })
  })
  app.querySelectorAll('[data-action="open-standings"]').forEach((el) => {
    el.addEventListener('click', () => {
      void openStandings()
    })
  })
  app.querySelectorAll('[data-action="open-settings"]').forEach((el) => {
    el.addEventListener('click', () => {
      openSettings()
    })
  })
  app.querySelectorAll('[data-action="download-backup"]').forEach((el) => {
    el.addEventListener('click', () => {
      void downloadBackupFromSettings()
    })
  })
  app.querySelectorAll('[data-action="download-csv"]').forEach((el) => {
    el.addEventListener('click', () => {
      void downloadCsvFromSettings()
    })
  })
  app.querySelectorAll('[data-action="standings-class"]').forEach((el) => {
    el.addEventListener('click', () => {
      void refreshStandings(el.dataset.classId)
    })
  })
  app.querySelectorAll('[data-action="standings-phase"]').forEach((el) => {
    el.addEventListener('click', () => {
      const next = el.dataset.phase === 'phase1' || el.dataset.phase === 'phase2' ? el.dataset.phase : 'all'
      if (state.standingsPhase === next) return
      setState({ standingsPhase: next })
    })
  })
  app.querySelectorAll('[data-action="restore-backup"]').forEach((el) => {
    el.addEventListener('click', () => {
      const input = app.querySelector('#restore-backup-input')
      if (!input) return
      input.value = ''
      input.click()
    })
  })
  const restoreInput = app.querySelector('#restore-backup-input')
  if (restoreInput) {
    restoreInput.addEventListener('change', async () => {
      const file = restoreInput.files?.[0]
      if (!file) return
      try {
        const result = await restoreFlightBackupFromFile(file)
        state.classId = result.classId || state.classId
        state.recordCache = {}
        const restored =
          result.kind === 'app'
            ? `Restored ${result.sessionCount} class session(s) and ${result.taskCount} task(s).`
            : `Restored ${result.taskCount} task(s) for ${result.classId} / flight ${result.flightId}. Open that flight on the schedule to see grades.`
        setState({
          menuOpen: false,
          error: '',
          statusMessage: restored,
        })
        await refreshClassSessions({ renderHome: false })
        await bootstrapStepData()
      } catch (err) {
        setState({
          menuOpen: false,
          error: err.message || 'Could not restore backup.',
          statusMessage: '',
        })
      }
    })
  }
  app.querySelectorAll('[data-open-notetaker]').forEach((el) => {
    el.addEventListener('click', () => {
      const code = String(el.dataset.openNotetaker || '').toUpperCase()
      const note = findNotetaker(code)
      if (!note) return
      const returnStep = isResourceStep(state.step)
        ? state.returnStep
        : rememberReturnStep()
      setState({
        returnStep,
        step: 'resources-view',
        resourceVersion: note.code.slice(-1),
        resourceCode: note.code,
        menuOpen: false,
      })
    })
  })
}

async function saveGrade(action) {
  const task = activeTaskRecord()
  if (!task) return
  const classId = requireClassId()
  if (!classId) {
    setState({ statusMessage: 'Set a class profile before grading.' })
    return
  }
  const result = action === 'clear' ? null : action
  const record = await setTaskGrade(classId, state.flightId, task.task, result)
  state.taskRecord = record
  state.recordCache[cacheKey(task.task)] = record
  state.classId = classId
  stopTimerTick()
  state.statusMessage = result
    ? `Saved ${resultLabel(result)} for ${task.task}${
        record.durationMs != null ? ` · ${formatDuration(record.durationMs)}` : ''
      }`
    : `Cleared result for ${task.task}`
  render()
}

async function beginTaskTimer() {
  const task = activeTaskRecord()
  if (!task) return
  const classId = requireClassId()
  if (!classId) {
    setState({ statusMessage: 'Set a class profile before starting the timer.' })
    return
  }
  const wasPaused =
    !state.taskRecord?.timerStartedAt &&
    typeof state.taskRecord?.timerAccumulatedMs === 'number' &&
    state.taskRecord.timerAccumulatedMs > 0
  const record = await startTaskTimer(classId, state.flightId, task.task)
  state.taskRecord = record
  state.recordCache[cacheKey(task.task)] = record
  state.classId = classId
  state.statusMessage = wasPaused
    ? `Timer resumed for ${task.task}`
    : `Timer started for ${task.task}`
  render()
  startTimerTick()
}

async function pauseActiveTimer() {
  const task = activeTaskRecord()
  if (!task) return
  const classId = requireClassId()
  if (!classId) {
    setState({ statusMessage: 'Set a class profile before pausing the timer.' })
    return
  }
  if (!state.taskRecord?.timerStartedAt) return
  const record = await pauseTaskTimer(classId, state.flightId, task.task)
  state.taskRecord = record
  state.recordCache[cacheKey(task.task)] = record
  state.classId = classId
  stopTimerTick()
  state.statusMessage = `Timer paused for ${task.task} · ${formatDuration(getTaskElapsedMs(record))}`
  render()
}

async function restartActiveTimer() {
  const task = activeTaskRecord()
  if (!task) return
  const classId = requireClassId()
  if (!classId) {
    setState({ statusMessage: 'Set a class profile before restarting the timer.' })
    return
  }
  const record = await restartTaskTimer(classId, state.flightId, task.task)
  state.taskRecord = record
  state.recordCache[cacheKey(task.task)] = record
  state.classId = classId
  state.statusMessage = `Timer restarted for ${task.task}`
  render()
  startTimerTick()
}

let timerTickId = null

function stopTimerTick() {
  if (timerTickId != null) {
    clearInterval(timerTickId)
    timerTickId = null
  }
}

function startTimerTick() {
  stopTimerTick()
  timerTickId = setInterval(() => {
    const started = state.taskRecord?.timerStartedAt
    const el = app.querySelector('#task-timer-display')
    if (!started || !el || state.step !== 'task') {
      stopTimerTick()
      return
    }
    el.textContent = formatDuration(getTaskElapsedMs(state.taskRecord))
  }, 250)
}

let timerPinCleanup = null

function stopTimerViewportPin() {
  if (typeof timerPinCleanup === 'function') timerPinCleanup()
  timerPinCleanup = null
}

function startTimerViewportPin() {
  stopTimerViewportPin()
  const el = app.querySelector('.task-timer-sticky')
  if (!el) return
  const shell = el.closest('.shell') || app.querySelector('.shell') || app
  let slot = el.closest('.task-timer-slot')
  if (!slot) {
    slot = document.createElement('div')
    slot.className = 'task-timer-slot'
    el.replaceWith(slot)
    slot.appendChild(el)
  }

  const clearPin = () => {
    el.classList.remove('is-pinned', 'is-keyboard')
    el.style.position = ''
    el.style.top = ''
    el.style.left = ''
    el.style.width = ''
    el.style.right = ''
    el.style.maxHeight = ''
    el.style.overflowY = ''
    el.style.transform = ''
    el.style.zIndex = ''
    slot.style.minHeight = ''
  }

  const apply = () => {
    if (!el.isConnected) return
    const vv = window.visualViewport
    const offsetTop = vv?.offsetTop || 0
    const offsetLeft = vv?.offsetLeft || 0
    const vvHeight = vv?.height || window.innerHeight
    const layoutHeight = window.innerHeight || document.documentElement.clientHeight
    const active = document.activeElement
    const fieldFocused =
      active instanceof HTMLElement && active.matches('input, textarea, select')
    const keyboardOpen = fieldFocused || layoutHeight - vvHeight > 80
    const stickY = offsetTop + 6
    const slotTop = slot.getBoundingClientRect().top
    if (slotTop > stickY) {
      clearPin()
      return
    }
    const shellRect = shell.getBoundingClientRect()
    el.classList.add('is-pinned')
    el.classList.toggle('is-keyboard', keyboardOpen)
    el.style.position = 'fixed'
    el.style.zIndex = '25'
    el.style.top = '0px'
    el.style.left = `${shellRect.left}px`
    el.style.width = `${Math.max(0, shellRect.width)}px`
    el.style.right = 'auto'
    el.style.maxHeight = keyboardOpen ? `${Math.max(96, vvHeight - 12)}px` : ''
    el.style.overflowY = keyboardOpen ? 'auto' : ''
    el.style.transform = `translate3d(${offsetLeft}px, ${stickY}px, 0)`
    slot.style.minHeight = `${el.offsetHeight}px`
  }
  apply()
  requestAnimationFrame(apply)
  const vv = window.visualViewport
  const onFocus = (event) => {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    if (!target.matches('input, textarea, select')) return
    apply()
    window.setTimeout(apply, 50)
    window.setTimeout(apply, 300)
    window.setTimeout(apply, 600)
  }
  vv?.addEventListener('resize', apply)
  vv?.addEventListener('scroll', apply)
  window.addEventListener('resize', apply)
  window.addEventListener('scroll', apply, { passive: true, capture: true })
  document.addEventListener('scroll', apply, { passive: true, capture: true })
  window.addEventListener('focusin', onFocus)
  window.addEventListener('focusout', onFocus)
  timerPinCleanup = () => {
    vv?.removeEventListener('resize', apply)
    vv?.removeEventListener('scroll', apply)
    window.removeEventListener('resize', apply)
    window.removeEventListener('scroll', apply, { capture: true })
    document.removeEventListener('scroll', apply, { capture: true })
    window.removeEventListener('focusin', onFocus)
    window.removeEventListener('focusout', onFocus)
    if (el.isConnected) clearPin()
  }
}

const TIMER_NUDGE_HOLD_DELAY_MS = 380
const TIMER_NUDGE_STAGE_MS = 480
const TIMER_NUDGE_INTERVALS_MS = [120, 90, 70, 55, 45, 38, 32]
const TIMER_NUDGE_MAX_STEP = 15

let timerNudgeHold = null
let timerNudgePersist = Promise.resolve()
let timerNudgePointerHandled = false

function timerNudgeStage(holdMs) {
  return Math.min(
    TIMER_NUDGE_INTERVALS_MS.length - 1,
    Math.max(0, Math.floor(Math.max(0, holdMs - TIMER_NUDGE_HOLD_DELAY_MS) / TIMER_NUDGE_STAGE_MS)),
  )
}

function applyTimerDeltaLocal(deltaSeconds) {
  const rec = state.taskRecord
  if (!rec) return 0
  const delta = Math.round(Number(deltaSeconds) || 0)
  if (!delta) return 0
  const before = getTaskElapsedMs(rec)
  const nextMs = Math.max(0, before + delta * 1000)
  const applied = Math.round((nextMs - before) / 1000)
  if (!applied) return 0
  if (rec.timerStartedAt) {
    rec.timerAccumulatedMs = nextMs
    rec.timerStartedAt = new Date().toISOString()
    rec.durationMs = null
  } else if (typeof rec.durationMs === 'number' && Number.isFinite(rec.durationMs)) {
    rec.durationMs = nextMs
    rec.timerAccumulatedMs = 0
  } else {
    rec.timerAccumulatedMs = nextMs
    rec.durationMs = null
  }
  const display = app.querySelector('#task-timer-display')
  if (display) display.textContent = formatDuration(getTaskElapsedMs(rec))
  if (rec.timerStartedAt) startTimerTick()
  return applied
}

function persistTimerNudge(deltaSeconds) {
  const delta = Math.round(Number(deltaSeconds) || 0)
  if (!delta) return timerNudgePersist
  const task = activeTaskRecord()
  const classId = requireClassId()
  if (!task || !classId) {
    if (!classId) setState({ statusMessage: 'Set a class profile before adjusting the timer.' })
    return timerNudgePersist
  }
  const taskCode = task.task
  const flightId = state.flightId
  timerNudgePersist = timerNudgePersist
    .then(async () => {
      const record = await adjustTaskTimer(classId, flightId, taskCode, delta)
      if (state.flightId !== flightId || activeTaskRecord()?.task !== taskCode) return
      if (timerNudgeHold) return
      state.taskRecord = record
      state.recordCache[cacheKey(task.task)] = record
      state.classId = classId
      const display = app.querySelector('#task-timer-display')
      if (display) display.textContent = formatDuration(getTaskElapsedMs(record))
      if (record.timerStartedAt) startTimerTick()
    })
    .catch((err) => {
      setState({ statusMessage: err.message || 'Could not adjust the timer.' })
    })
  return timerNudgePersist
}

function stopTimerNudgeHold() {
  const hold = timerNudgeHold
  if (!hold) return
  timerNudgeHold = null
  if (hold.delayId != null) window.clearTimeout(hold.delayId)
  if (hold.repeatId != null) window.clearTimeout(hold.repeatId)
  hold.button?.classList.remove('is-holding')
  persistTimerNudge(hold.netDelta)
}

function startTimerNudgeHold(button, sign, pointerId) {
  if (timerNudgeHold?.button === button) return
  stopTimerNudgeHold()
  const first = applyTimerDeltaLocal(sign)
  const hold = {
    button,
    pointerId,
    sign,
    netDelta: first,
    startedAt: Date.now(),
    delayId: null,
    repeatId: null,
  }
  timerNudgeHold = hold
  button.classList.add('is-holding')

  const repeat = () => {
    if (timerNudgeHold !== hold) return
    const stage = timerNudgeStage(Date.now() - hold.startedAt)
    const step = Math.min(TIMER_NUDGE_MAX_STEP, 2 ** stage)
    hold.netDelta += applyTimerDeltaLocal(hold.sign * step)
    hold.repeatId = window.setTimeout(repeat, TIMER_NUDGE_INTERVALS_MS[stage])
  }

  hold.delayId = window.setTimeout(() => {
    hold.delayId = null
    if (timerNudgeHold !== hold) return
    repeat()
  }, TIMER_NUDGE_HOLD_DELAY_MS)
}

async function nudgeActiveTimer(deltaSeconds) {
  const applied = applyTimerDeltaLocal(deltaSeconds)
  await persistTimerNudge(applied)
}

window.addEventListener('blur', () => stopTimerNudgeHold())
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopTimerNudgeHold()
})

async function switchPenalty(penaltyId, optionIndex) {
  const task = activeTaskRecord()
  if (!task || !penaltyId) return
  const classId = requireClassId()
  if (!classId) return
  const options = penaltiesForTask(task.task)
  const penalty = options[Number(optionIndex)]
  if (!penalty) return
  const text = penalty.detail || penalty.label
  const seconds =
    typeof penalty.seconds === 'number' && penalty.seconds > 0 ? penalty.seconds : null
  const running = penaltyTimers.get(penaltyId)
  const startedAt = running?.startedAt
  const elapsedSec =
    running && Number.isFinite(startedAt)
      ? Math.max(0, (Date.now() - startedAt) / 1000)
      : 0
  const record = await updateTaskPenalty(classId, state.flightId, task.task, penaltyId, {
    text,
    seconds,
  })
  state.taskRecord = record
  state.recordCache[cacheKey(task.task)] = record
  state.classId = classId
  state.statusMessage = `Penalty switched for ${task.task}`
  if (running) stopPenaltyCountdown(penaltyId)
  render()
  if (!running) return
  if (seconds) {
    const remaining = Math.max(0, seconds - elapsedSec)
    if (remaining > 0) {
      startPenaltyCountdown(penaltyId, remaining, { startedAt })
    } else {
      const selectorId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(penaltyId)
          : String(penaltyId).replace(/"/g, '\\"')
      const label = app.querySelector(`[data-penalty-countdown="${selectorId}"]`)
      if (label) label.textContent = '0s'
    }
  }
}

async function savePenalty(index) {
  const task = activeTaskRecord()
  if (!task) return
  const classId = requireClassId()
  if (!classId) {
    setState({ statusMessage: 'Set a class profile before logging penalties.' })
    return
  }
  const options = penaltiesForTask(task.task)
  const penalty = options[Number(index)]
  if (!penalty) return
  const text = typeof penalty === 'string' ? penalty : penalty.detail || penalty.label
  const seconds =
    typeof penalty === 'object' && typeof penalty.seconds === 'number' ? penalty.seconds : null
  const record = await addTaskPenalty(classId, state.flightId, task.task, text, seconds)
  state.taskRecord = record
  state.recordCache[cacheKey(task.task)] = record
  state.classId = classId
  state.statusMessage = `Penalty recorded for ${task.task}`
  const newest = record?.penalties?.[record.penalties.length - 1]
  flashPenaltyId = newest?.id || null
  render()
  if (newest?.id && newest.seconds) {
    startPenaltyCountdown(newest.id, newest.seconds, {
      startedAt: newest.countdownStartedAt || Date.now(),
    })
  }
  if (flashPenaltyId) {
    window.setTimeout(() => {
      const selectorId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(flashPenaltyId)
          : String(flashPenaltyId).replace(/"/g, '\\"')
      app.querySelector(`[data-recorded-penalty="${selectorId}"]`)?.classList.remove(
        'is-just-recorded',
      )
      if (flashPenaltyId === newest?.id) flashPenaltyId = null
    }, 2200)
  }
}

async function saveComment(kind = 'student') {
  const task = activeTaskRecord()
  if (!task) return
  const classId = requireClassId()
  if (!classId) {
    setState({ statusMessage: 'Set a class profile before saving comments.' })
    return
  }
  const textarea = app.querySelector(`#task-comment-${kind}`)
  const text = textarea?.value || ''
  let meta = {}
  if (kind === 'student') {
    const select = app.querySelector('#task-comment-student-select')
    const studentId = select?.value || ''
    if (studentId) {
      const student = commentStudentsForTask(task.task).students.find((s) => s.id === studentId)
      if (student) {
        meta = { studentId: student.id, studentName: student.name }
      }
    }
  }
  try {
    const record = await addTaskComment(classId, state.flightId, task.task, text, kind, meta)
    state.taskRecord = record
    state.recordCache[cacheKey(task.task)] = record
    state.classId = classId
    state.statusMessage =
      kind === 'operational'
        ? `Operational/equipment comment saved for ${task.task}`
        : meta.studentName
          ? `Student comment saved for ${task.task} · ${meta.studentName}`
          : `Student comment saved for ${task.task}`
    render()
    requestAnimationFrame(() => {
      const section = app.querySelector(`[data-comment-section="${kind}"]`)
      const dropdown = app.querySelector(`[data-comments-dropdown="${kind}"]`)
      if (dropdown) dropdown.open = false
      const target = dropdown || section
      if (!target) return
      target.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    })
  } catch (err) {
    setState({ statusMessage: err.message || 'Could not save comment.' })
  }
}

async function clearPenalties() {
  const task = activeTaskRecord()
  if (!task) return
  const classId = requireClassId()
  if (!classId) {
    setState({ statusMessage: 'Set a class profile first.' })
    return
  }
  const previous = state.taskRecord?.penalties || []
  previous.forEach((p) => {
    if (p?.id) stopPenaltyCountdown(p.id)
  })
  const record = await clearTaskPenalties(classId, state.flightId, task.task)
  state.taskRecord = record
  state.recordCache[cacheKey(task.task)] = record
  state.classId = classId
  state.statusMessage = `Cleared penalties for ${task.task}`
  render()
}

async function clearComments(kind = 'student') {
  const task = activeTaskRecord()
  if (!task) return
  const classId = requireClassId()
  if (!classId) {
    setState({ statusMessage: 'Set a class profile first.' })
    return
  }
  const record = await clearTaskComments(classId, state.flightId, task.task, kind)
  state.taskRecord = record
  state.recordCache[cacheKey(task.task)] = record
  state.classId = classId
  state.statusMessage =
    kind === 'operational'
      ? `Cleared operational/equipment comments for ${task.task}`
      : `Cleared student comments for ${task.task}`
  render()
}

async function clearInjuries() {
  const task = activeTaskRecord()
  if (!task) return
  const classId = requireClassId()
  if (!classId) {
    setState({ statusMessage: 'Set a class profile first.' })
    return
  }
  const record = await clearTaskInjuries(classId, state.flightId, task.task)
  state.taskRecord = record
  state.recordCache[cacheKey(task.task)] = record
  state.classId = classId
  state.statusMessage = `Cleared injuries for ${task.task}`
  render()
}

async function deleteInjury(injuryId) {
  const task = activeTaskRecord()
  if (!task || !injuryId) return
  const classId = requireClassId()
  if (!classId) {
    setState({ statusMessage: 'Set a class profile first.' })
    return
  }
  const record = await removeTaskInjury(classId, state.flightId, task.task, injuryId)
  state.taskRecord = record
  state.recordCache[cacheKey(task.task)] = record
  state.classId = classId
  state.statusMessage = `Deleted injury for ${task.task}`
  render()
}

async function deletePenalty(penaltyId) {
  const task = activeTaskRecord()
  if (!task || !penaltyId) return
  const classId = requireClassId()
  if (!classId) {
    setState({ statusMessage: 'Set a class profile first.' })
    return
  }
  stopPenaltyCountdown(penaltyId)
  const record = await removeTaskPenalty(classId, state.flightId, task.task, penaltyId)
  state.taskRecord = record
  state.recordCache[cacheKey(task.task)] = record
  state.classId = classId
  state.statusMessage = `Deleted penalty for ${task.task}`
  render()
}

async function deleteComment(commentId, kind = 'student') {
  const task = activeTaskRecord()
  if (!task || !commentId) return
  const classId = requireClassId()
  if (!classId) {
    setState({ statusMessage: 'Set a class profile first.' })
    return
  }
  const record = await removeTaskComment(
    classId,
    state.flightId,
    task.task,
    commentId,
    kind,
  )
  state.taskRecord = record
  state.recordCache[cacheKey(task.task)] = record
  state.classId = classId
  state.statusMessage = `Deleted comment for ${task.task}`
  render()
}

async function toggleRubricMark(criterion, level) {
  const task = activeTaskRecord()
  if (!task || !criterion || !level) return
  const classId = requireClassId()
  if (!classId) {
    setState({ statusMessage: 'Set a class profile before scoring the rubric.' })
    return
  }
  const record = await setRubricMark(classId, state.flightId, task.task, criterion, level)
  state.taskRecord = record
  state.recordCache[cacheKey(task.task)] = record
  state.classId = classId
  const selected = record.rubric?.[criterion]
  state.statusMessage = selected
    ? `${RUBRIC_CRITERIA.find((c) => c.id === criterion)?.label || criterion}: ${rubricLevelLabel(selected)}`
    : `Cleared rubric mark for ${RUBRIC_CRITERIA.find((c) => c.id === criterion)?.label || criterion}`
  render()
}

async function clearRubric() {
  const task = activeTaskRecord()
  if (!task) return
  const classId = requireClassId()
  if (!classId) {
    setState({ statusMessage: 'Set a class profile first.' })
    return
  }
  const record = await clearTaskRubric(classId, state.flightId, task.task)
  state.taskRecord = record
  state.recordCache[cacheKey(task.task)] = record
  state.classId = classId
  state.statusMessage = `Cleared rubric for ${task.task}`
  render()
}

function bindTaskActions() {
  app.querySelectorAll('[data-grade]').forEach((el) => {
    el.addEventListener('click', () => saveGrade(el.dataset.grade))
  })
  app.querySelectorAll('[data-action="start-timer"]').forEach((el) => {
    el.addEventListener('click', () => beginTaskTimer())
  })
  app.querySelectorAll('[data-action="pause-timer"]').forEach((el) => {
    el.addEventListener('click', () => pauseActiveTimer())
  })
  app.querySelectorAll('[data-action="restart-timer"]').forEach((el) => {
    el.addEventListener('click', () => restartActiveTimer())
  })
  app.querySelectorAll('[data-action="nudge-timer"]').forEach((el) => {
    const sign = Number(el.dataset.delta) < 0 ? -1 : 1
    el.addEventListener(
      'pointerdown',
      (event) => {
        if (!event.isPrimary) return
        if (event.pointerType === 'mouse' && event.button !== 0) return
        event.preventDefault()
        timerNudgePointerHandled = true
        try {
          el.setPointerCapture(event.pointerId)
        } catch {
          /* capture is optional */
        }
        startTimerNudgeHold(el, sign, event.pointerId)
      },
      { passive: false },
    )
    el.addEventListener('pointerup', () => stopTimerNudgeHold())
    el.addEventListener('pointercancel', () => stopTimerNudgeHold())
    el.addEventListener('lostpointercapture', () => stopTimerNudgeHold())
    el.addEventListener('contextmenu', (event) => event.preventDefault())
    el.addEventListener('click', (event) => {
      if (timerNudgePointerHandled) {
        timerNudgePointerHandled = false
        event.preventDefault()
        return
      }
      void nudgeActiveTimer(sign)
    })
  })
  app.querySelectorAll('[data-switch-penalty]').forEach((el) => {
    el.addEventListener('change', () => {
      void switchPenalty(el.dataset.switchPenalty, el.value)
    })
  })
  app.querySelectorAll('[data-action="quick-comment"]').forEach((el) => {
    el.addEventListener('click', () => {
      const item = QUICK_STUDENT_COMMENTS[Number(el.dataset.quickIndex)]
      if (!item) return
      const textarea = app.querySelector('#task-comment-student')
      if (textarea) textarea.value = item.text
      void saveComment('student')
    })
  })
  app.querySelectorAll('[data-record-penalty]').forEach((el) => {
    el.addEventListener('click', () => savePenalty(el.dataset.recordPenalty))
  })
  app.querySelectorAll('[data-action="next-task"]').forEach((el) => {
    el.addEventListener('click', () => {
      void openNextTask()
    })
  })
  app.querySelectorAll('[data-action="return-to-schedule"]').forEach((el) => {
    el.addEventListener('click', () => {
      void returnToSchedule()
    })
  })
  const recorded = Array.isArray(state.taskRecord?.penalties) ? state.taskRecord.penalties : []
  recorded.forEach((p) => {
    if (!p?.id || penaltyTimers.has(p.id) || !p.countdownStartedAt) return
    const left = penaltyStoredRemaining(p)
    if (left == null || left <= 0) return
    startPenaltyCountdown(p.id, left, { startedAt: p.countdownStartedAt })
  })
  app.querySelectorAll('[data-rubric-criterion]').forEach((el) => {
    el.addEventListener('click', () =>
      toggleRubricMark(el.dataset.rubricCriterion, el.dataset.rubricLevel),
    )
  })
  app.querySelectorAll('[data-action="clear-rubric"]').forEach((el) => {
    el.addEventListener('click', () => clearRubric())
  })
  app.querySelectorAll('[data-action="submit-comment"]').forEach((el) => {
    el.addEventListener('click', () => saveComment(el.dataset.commentKind || 'student'))
  })
  app.querySelectorAll('[data-action="clear-penalties"]').forEach((el) => {
    el.addEventListener('click', () => clearPenalties())
  })
  app.querySelectorAll('[data-action="clear-comments"]').forEach((el) => {
    el.addEventListener('click', () => clearComments(el.dataset.commentKind || 'student'))
  })
  app.querySelectorAll('[data-action="open-injury"]').forEach((el) => {
    el.addEventListener('click', openInjuryModal)
  })
  app.querySelectorAll('[data-action="clear-injuries"]').forEach((el) => {
    el.addEventListener('click', () => clearInjuries())
  })
  app.querySelectorAll('[data-delete-penalty]').forEach((el) => {
    el.addEventListener('click', () => deletePenalty(el.dataset.deletePenalty))
  })
  app.querySelectorAll('[data-delete-comment]').forEach((el) => {
    el.addEventListener('click', () =>
      deleteComment(el.dataset.deleteComment, el.dataset.commentKind || 'student'),
    )
  })
  app.querySelectorAll('[data-delete-injury]').forEach((el) => {
    el.addEventListener('click', () => deleteInjury(el.dataset.deleteInjury))
  })
  if (state.taskRecord?.timerStartedAt) startTimerTick()
  else stopTimerTick()
  startTimerViewportPin()
}

async function openScheduledTask(phase, index) {
  if (!phase || Number.isNaN(Number(index))) return
  state.step = 'task'
  state.activeTask = { phase, index: Number(index) }
  state.menuOpen = false
  state.statusMessage = ''
  requireClassId()
  state.classId = getClassId()
  await refreshTaskRecord()
  saveLastSession()
  render()
}

async function openNextTask() {
  const next = nextScheduledTask()
  if (!next) return
  await openScheduledTask(next.phase, next.index)
}

async function returnToSchedule() {
  state.activeTask = null
  state.taskRecord = null
  state.menuOpen = false
  state.step = 'schedule'
  state.statusMessage = ''
  await preloadFlightRecords()
  saveLastSession()
  render()
}

async function savePendingPhasePdf() {
  const pending = pendingPhasePdf
  if (!pending?.blob) {
    setState({
      modal: state.modal?.type === 'save-pdf' ? { ...state.modal, error: 'PDF is no longer available. Build it again.' } : state.modal,
    })
    return
  }
  try {
    const how = await savePdfFile(pending.blob, pending.filename)
    if (how === 'cancelled') return
    pendingPhasePdf = null
    setState({
      modal: null,
      statusMessage: `Saved ${pending.filename} to this device.`,
    })
  } catch (err) {
    setState({
      modal: {
        ...(state.modal || { type: 'save-pdf', filename: pending.filename }),
        error: err.message || 'Could not save the PDF. Try again and choose Save to Files.',
      },
    })
  }
}

async function downloadCurrentFlightReport(phase = '1') {
  const flight = selectedFlight()
  const sq = selectedSquadron() || squadronForFlightId(state.flightId)
  const classId = requireClassId()
  if (!classId) {
    setState({ statusMessage: 'Set a class profile before downloading a PDF.' })
    return
  }
  if (!flight) {
    setState({ statusMessage: 'Select a flight first.' })
    return
  }
  const phaseKey = String(phase) === '2' ? '2' : '1'
  try {
    setState({ statusMessage: 'Building phase PDF…' })
    const result = await downloadPhasePdf({
      classId,
      flightId: flight.id,
      displayId: flight.displayId || flight.id,
      squadron: sq,
      phase1: flight.phase1 || [],
      phase2: flight.phase2 || [],
      phase: phaseKey,
    })
    pendingPhasePdf = { blob: result.blob, filename: result.filename }
    if (pdfSaveNeedsGesture()) {
      setState({
        modal: {
          type: 'save-pdf',
          phase: result.phase,
          filename: result.filename,
          error: '',
        },
        statusMessage: `${result.phase} PDF is ready. Save it to this device.`,
      })
      return
    }
    const how = await savePdfFile(result.blob, result.filename)
    if (how === 'cancelled') {
      pendingPhasePdf = null
      setState({ statusMessage: 'PDF save cancelled.' })
      return
    }
    pendingPhasePdf = null
    setState({
      statusMessage: `Saved ${result.phase} PDF to this device · ${result.filename} · ${result.taskCount} task page${
        result.taskCount === 1 ? '' : 's'
      }`,
    })
  } catch (err) {
    const msg = String(err?.message || '')
    const staleModule = /Failed to fetch dynamically imported module|error loading dynamically imported module/i.test(
      msg,
    )
    setState({
      statusMessage: staleModule
        ? 'Phase PDF needs a fresh page. Refresh, then tap Download again.'
        : msg || 'Could not download phase PDF.',
    })
  }
}

async function bootstrapStepData() {
  if (state.step === 'schedule') {
    await preloadFlightRecords()
    render()
  } else if (state.step === 'task') {
    await refreshTaskRecord()
    render()
  }
}

function startNewClass() {
  resetToUpload()
}

function bindClassProfile() {
  const form = app.querySelector('#class-profile-form')
  const input = app.querySelector('#class-id-input')
  if (!form) return
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    const value = String(input?.value || '').trim()
    if (!value) {
      setState({ error: 'Enter a class profile name (example: 26G).' })
      return
    }
    const classId = setClassId(value)
    const nextStep = state.workbook ? 'squadron' : 'upload'
    setState({
      classId,
      error: '',
      step: nextStep,
      returnStep: nextStep,
      squadronId: null,
      flightId: null,
      activeTask: null,
      recordCache: {},
      taskRecord: null,
      statusMessage: `Class session ${classId} ready`,
    })
  })
  input?.addEventListener('input', () => {
    const hint = app.querySelector('.class-profile-hint strong')
    if (hint) hint.textContent = String(input.value || '').trim() || '26G'
  })
}

function bindLock() {
  const form = app.querySelector('#lock-form')
  const input = app.querySelector('#app-password')
  if (!form) return
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    void (async () => {
      const value = String(input?.value || '')
      try {
        if (apiEnabled()) {
          await apiLogin(value)
        } else if (value !== APP_PASSWORD) {
          throw new Error('Incorrect password.')
        }
        unlockSession()
        setState({ unlocked: true, authError: '' })
        void refreshClassSessions()
      } catch (err) {
        clearApiToken()
        setState({
          unlocked: false,
          authError: err.message || 'Incorrect password.',
        })
        requestAnimationFrame(() => {
          const next = app.querySelector('#app-password')
          if (next) next.focus()
        })
      }
    })()
  })
}

function render() {
  stopTimerNudgeHold()
  if (!state.unlocked) {
    disconnectAppLive()
    stopHomeSessionWatch()
    stopTimerViewportPin()
    stopTimerTick()
    app.innerHTML = renderLock()
    bindLock()
    return
  }

  connectAppLive()
  if (state.step === 'upload') startHomeSessionWatch()
  else stopHomeSessionWatch()

  let html = ''
  if (state.step === 'upload') html = renderUpload()
  else if (state.step === 'class-profile') html = renderClassProfile()
  else if (state.step === 'squadron') html = renderSquadron()
  else if (state.step === 'flight') html = renderFlight()
  else if (state.step === 'schedule') html = renderSchedule()
  else if (state.step === 'task') html = renderTask()
  else if (state.step === 'resources-list') html = renderResourcesList()
  else if (state.step === 'resources-view') html = renderResourcesView()
  else if (state.step === 'standings') html = renderStandings()
  else if (state.step === 'settings') html = renderSettings()

  stopTimerViewportPin()
  app.innerHTML = `${renderSideMenu()}${html}${renderModal()}`

  if (state.step === 'upload' && !state.sessionsLoaded && !state.sessionsLoading) {
    void refreshClassSessions()
  }
  if (state.step === 'class-profile') bindClassProfile()
  bindChrome()
  bindModal()
  if (state.step === 'task') bindTaskActions()
  else stopTimerTick()

  app.querySelectorAll('[data-action="reset"]').forEach((el) => {
    el.addEventListener('click', resetToUpload)
  })
  app.querySelectorAll('[data-action="go-back"]').forEach((el) => {
    el.addEventListener('click', () => {
      void goBack()
    })
  })
  app.querySelectorAll('[data-action="start-new-class"]').forEach((el) => {
    el.addEventListener('click', startNewClass)
  })
  app.querySelectorAll('[data-action="resume-last-schedule"]').forEach((el) => {
    el.addEventListener('click', () => {
      void resumeLastSchedule()
    })
  })
  app.querySelectorAll('[data-action="download-flight-report"]').forEach((el) => {
    el.addEventListener('click', () => downloadCurrentFlightReport(el.dataset.phase || '1'))
  })
  app.querySelectorAll('[data-action="open-task-change"]').forEach((el) => {
    el.addEventListener('click', openTaskChangeModal)
  })
  app.querySelectorAll('[data-action="open-student-names"]').forEach((el) => {
    el.addEventListener('click', openStudentNamesModal)
  })
  app.querySelectorAll('[data-squadron]').forEach((el) => {
    el.addEventListener('click', () => {
      if (el.disabled) return
      setState({
        step: 'flight',
        squadronId: el.dataset.squadron,
        flightId: null,
        activeTask: null,
        menuOpen: false,
      })
    })
  })
  app.querySelectorAll('[data-flight]').forEach((el) => {
    el.addEventListener('click', async () => {
      state.flightId = el.dataset.flight
      state.activeTask = null
      state.menuOpen = false
      state.step = 'schedule'
      requireClassId()
      state.classId = getClassId()
      saveLastSession()
      render()
      try {
        await preloadFlightRecords()
        saveLastSession()
        render()
      } catch (err) {
        setState({
          statusMessage: err.message || 'Could not refresh live scores. Schedule is still available.',
        })
      }
    })
  })
  app.querySelectorAll('[data-open-task]').forEach((el) => {
    el.addEventListener('click', async () => {
      const [phase, indexRaw] = String(el.dataset.openTask).split(':')
      const index = Number(indexRaw)
      if (!phase || Number.isNaN(index)) return
      await openScheduledTask(phase, index)
    })
  })
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.modal) {
    closeModal()
    return
  }
  if (e.key === 'Escape' && state.menuOpen) {
    setState({ menuOpen: false })
  }
})

render()
