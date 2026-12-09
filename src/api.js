/**
 * Shared Cloud API client (Cloud Run + Cloud SQL).
 * When VITE_USE_API=1, grades sync across devices via Postgres + SSE.
 */

const TOKEN_KEY = 'projx-api-token-v1'

export function apiEnabled() {
  return String(import.meta.env.VITE_USE_API || '') === '1'
}

export function getApiToken() {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || ''
  } catch {
    return ''
  }
}

export function setApiToken(token) {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token)
    else sessionStorage.removeItem(TOKEN_KEY)
  } catch {
    /* ignore */
  }
}

export function clearApiToken() {
  setApiToken('')
}

function apiBase() {
  return String(import.meta.env.VITE_API_BASE || '').replace(/\/$/, '')
}

async function request(path, options = {}) {
  const headers = new Headers(options.headers || {})
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json')
  }
  const token = getApiToken()
  if (token) headers.set('Authorization', `Bearer ${token}`)

  const res = await fetch(`${apiBase()}${path}`, {
    ...options,
    headers,
  })

  let data = null
  const text = await res.text()
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = { error: text }
    }
  }

  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`)
  }
  return data
}

export async function apiLogin(password) {
  const data = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ password }),
  })
  if (data?.token) setApiToken(data.token)
  return data
}

export async function apiGetRecord(classId, flightId, taskCode) {
  const data = await request(
    `/api/records/${encodeURIComponent(classId)}/${encodeURIComponent(flightId)}/${encodeURIComponent(taskCode)}`,
  )
  return data?.record || null
}

export async function apiListRecords(classId, flightId) {
  const data = await request(
    `/api/records/${encodeURIComponent(classId)}/${encodeURIComponent(flightId)}`,
  )
  return Array.isArray(data?.records) ? data.records : []
}

export async function apiPutRecord(record) {
  const data = await request(
    `/api/records/${encodeURIComponent(record.classId)}/${encodeURIComponent(record.flightId)}/${encodeURIComponent(record.taskCode)}`,
    {
      method: 'PUT',
      body: JSON.stringify(record),
    },
  )
  return data?.record || record
}

export async function apiDeleteRecord(classId, flightId, taskCode) {
  await request(
    `/api/records/${encodeURIComponent(classId)}/${encodeURIComponent(flightId)}/${encodeURIComponent(taskCode)}`,
    { method: 'DELETE' },
  )
}

export async function apiGetStudents(classId, flightId) {
  const data = await request(
    `/api/students/${encodeURIComponent(classId)}/${encodeURIComponent(flightId)}`,
  )
  return {
    students: Array.isArray(data?.students) ? data.students : [],
    loadouts: Array.isArray(data?.loadouts) ? data.loadouts : [],
  }
}

export async function apiGetStandings(classId = '') {
  if (classId) {
    const data = await request(`/api/standings/${encodeURIComponent(classId)}`)
    return data?.standings || { classId, squadrons: [] }
  }
  const data = await request('/api/standings')
  return Array.isArray(data?.classes) ? data.classes : []
}

export async function apiListSessions() {
  const data = await request('/api/sessions')
  return Array.isArray(data?.sessions) ? data.sessions : []
}

export async function apiGetSession(classId, groupKey = '') {
  const path = groupKey
    ? `/api/sessions/${encodeURIComponent(classId)}/${encodeURIComponent(groupKey)}`
    : `/api/sessions/${encodeURIComponent(classId)}`
  const data = await request(path)
  return data?.session || null
}

export async function apiPutSession(classId, { fileName, workbook }) {
  const data = await request(`/api/sessions/${encodeURIComponent(classId)}`, {
    method: 'PUT',
    body: JSON.stringify({ fileName, workbook }),
  })
  return data?.session || null
}

export async function apiExportAll() {
  const data = await request('/api/export')
  return {
    sessions: Array.isArray(data?.sessions) ? data.sessions : [],
    records: Array.isArray(data?.records) ? data.records : [],
    students: Array.isArray(data?.students) ? data.students : [],
  }
}

export async function apiRestoreAll(payload) {
  return request('/api/restore', {
    method: 'POST',
    body: JSON.stringify(payload || {}),
  })
}

export async function apiResetAll(password) {
  const data = await request('/api/reset', {
    method: 'POST',
    body: JSON.stringify({ password }),
  })
  return data
}

export async function apiSetStudents(classId, flightId, students, loadouts = null) {
  const data = await request(
    `/api/students/${encodeURIComponent(classId)}/${encodeURIComponent(flightId)}`,
    {
      method: 'PUT',
      body: JSON.stringify({
        students,
        ...(Array.isArray(loadouts) ? { loadouts } : {}),
      }),
    },
  )
  return {
    students: Array.isArray(data?.students) ? data.students : students,
    loadouts: Array.isArray(data?.loadouts) ? data.loadouts : loadouts || [],
  }
}

function openEventSource(query, handlers = {}) {
  const token = encodeURIComponent(getApiToken() || '')
  const url = `${apiBase()}/api/events?${query}&token=${token}`
  const es = new EventSource(url)

  const parse = (ev, fn) => {
    try {
      fn?.(JSON.parse(ev.data))
    } catch {
      fn?.({})
    }
  }

  const onRecord = (ev) => parse(ev, handlers.onRecordUpdated)
  const onDeleted = (ev) => parse(ev, handlers.onRecordDeleted)
  const onStudents = (ev) => parse(ev, handlers.onStudentsUpdated)
  const onSession = (ev) => parse(ev, handlers.onSessionUpdated)
  const onReset = (ev) => parse(ev, handlers.onDataReset)

  es.addEventListener('record-updated', onRecord)
  es.addEventListener('record-deleted', onDeleted)
  es.addEventListener('students-updated', onStudents)
  es.addEventListener('session-updated', onSession)
  es.addEventListener('data-reset', onReset)
  es.onerror = () => {
    handlers.onError?.()
  }

  return () => {
    es.removeEventListener('record-updated', onRecord)
    es.removeEventListener('record-deleted', onDeleted)
    es.removeEventListener('students-updated', onStudents)
    es.removeEventListener('session-updated', onSession)
    es.removeEventListener('data-reset', onReset)
    es.close()
  }
}

/** Home / app-wide live events (wipe, new class matrix). */
export function subscribeAppEvents(handlers = {}) {
  if (!apiEnabled()) return () => {}
  return openEventSource('scope=app', handlers)
}

/**
 * Subscribe to live flight updates. Returns an unsubscribe function.
 */
export function subscribeFlight(classId, flightId, handlers = {}) {
  if (!apiEnabled() || !classId || !flightId) return () => {}
  return openEventSource(
    `classId=${encodeURIComponent(classId)}&flightId=${encodeURIComponent(flightId)}`,
    handlers,
  )
}
