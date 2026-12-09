import { apiEnabled, apiGetSession, apiListSessions, apiPutSession } from './api.js'
import { matrixGroupKey, squadronsInFlights } from './squadrons.js'

const LOCAL_KEY = 'projx-class-sessions-v2'

function readLocalMap() {
  try {
    const data = JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}')
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}

function writeLocalMap(map) {
  localStorage.setItem(LOCAL_KEY, JSON.stringify(map))
}

function localKey(classId, groupKey) {
  return `${String(classId || '').toUpperCase()}::${groupKey || 'all'}`
}

function summarize(session) {
  const flights = Array.isArray(session?.workbook?.flights) ? session.workbook.flights : []
  const squadronIds = Array.isArray(session?.squadronIds)
    ? session.squadronIds
    : squadronsInFlights(flights).map((s) => s.id)
  return {
    classId: String(session?.classId || '').toUpperCase(),
    groupKey: session?.groupKey || matrixGroupKey(squadronIds),
    squadronIds,
    fileName: String(session?.fileName || session?.workbook?.fileLabel || ''),
    flightCount: Number(session?.flightCount) || flights.length,
    updatedAt: session?.updatedAt || null,
  }
}

export async function listClassSessions() {
  if (apiEnabled()) return apiListSessions()
  return Object.values(readLocalMap()).map(summarize)
}

export async function listFullClassSessions() {
  if (apiEnabled()) return apiListSessions()
  return Object.values(readLocalMap())
}

export async function getClassSession(classId, groupKey = '') {
  const id = String(classId || '').trim().toUpperCase()
  if (!id) return null
  if (apiEnabled()) return apiGetSession(id, groupKey)
  const map = readLocalMap()
  if (groupKey) return map[localKey(id, groupKey)] || null
  const matches = Object.values(map).filter((s) => s.classId === id)
  return matches.length === 1 ? matches[0] : null
}

export function clearLocalSessions() {
  try {
    localStorage.removeItem(LOCAL_KEY)
  } catch {
    /* ignore */
  }
}

export async function saveClassSession(classId, { fileName, workbook }) {
  const id = String(classId || '').trim().toUpperCase()
  if (!id) throw new Error('Enter a class name (example: 26G).')
  if (!workbook || !Array.isArray(workbook.flights) || workbook.flights.length === 0) {
    throw new Error('Workbook is missing flight rows.')
  }
  const squadronIds = squadronsInFlights(workbook.flights).map((s) => s.id)
  const groupKey = matrixGroupKey(squadronIds)
  const session = {
    classId: id,
    groupKey,
    squadronIds,
    fileName: fileName || workbook.fileLabel || '',
    flightCount: workbook.flights.length,
    workbook,
    updatedAt: new Date().toISOString(),
  }
  if (apiEnabled()) {
    return apiPutSession(id, { fileName: session.fileName, workbook })
  }
  const map = readLocalMap()
  map[localKey(id, groupKey)] = session
  writeLocalMap(map)
  return session
}
