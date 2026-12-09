import cors from 'cors'
import express from 'express'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  deleteRecord,
  exportAllData,
  getRecord,
  getClassStandings,
  getSession,
  getStudents,
  healthCheck,
  importAllData,
  initDb,
  listRecords,
  listStandingClasses,
  listSessions,
  putRecord,
  putSession,
  resetAllData,
  setStudents,
} from './db.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT || 8080)
const APP_PASSWORD = process.env.APP_PASSWORD || 'redpants1950'
const RESET_PASSWORD = process.env.RESET_PASSWORD || 'sosredpants1950'
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(__dirname, 'public')

const app = express()
app.set('trust proxy', true)
app.use(cors())
app.use(express.json({ limit: '10mb' }))

/** @type {Map<string, Set<import('express').Response>>} */
const sseClients = new Map()

function roomKey(classId, flightId) {
  return `${String(classId || '').toUpperCase()}::${String(flightId || '').toUpperCase()}`
}

function broadcastAll(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  for (const clients of sseClients.values()) {
    if (!clients?.size) continue
    for (const res of clients) {
      try {
        res.write(payload)
      } catch {
        clients.delete(res)
      }
    }
  }
}

function broadcast(classId, flightId, event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  const prefix = `${String(classId || '').toUpperCase()}::`
  const targets = []
  if (flightId === '*') {
    for (const [key, clients] of sseClients) {
      if (key.startsWith(prefix) && clients?.size) targets.push(clients)
    }
  } else {
    const clients = sseClients.get(roomKey(classId, flightId))
    if (clients?.size) targets.push(clients)
  }
  for (const clients of targets) {
    for (const res of clients) {
      try {
        res.write(payload)
      } catch {
        clients.delete(res)
      }
    }
  }
}

function requireAuth(req, res, next) {
  const path = req.path || ''
  if (path === '/health' || path === '/api/health' || path === '/auth/login' || path === '/api/auth/login') {
    return next()
  }
  if (req.method === 'GET' && (path === '/events' || path === '/api/events')) {
    // EventSource cannot set custom headers; accept query token.
    const token = req.query.token || req.headers.authorization?.replace(/^Bearer\s+/i, '')
    if (token && token === APP_PASSWORD) return next()
    return res.status(401).json({ error: 'Unauthorized' })
  }
  const header = req.headers.authorization || ''
  const token = header.replace(/^Bearer\s+/i, '')
  if (token === APP_PASSWORD) return next()
  return res.status(401).json({ error: 'Unauthorized' })
}

app.get('/api/health', async (_req, res) => {
  try {
    await healthCheck()
    res.json({ ok: true, db: true })
  } catch (err) {
    res.status(503).json({ ok: false, db: false, error: String(err.message || err) })
  }
})

app.post('/api/auth/login', (req, res) => {
  const password = String(req.body?.password || '')
  if (password !== APP_PASSWORD) {
    return res.status(401).json({ error: 'Invalid password' })
  }
  res.json({ ok: true, token: APP_PASSWORD })
})

app.use('/api', requireAuth)

app.get('/api/events', (req, res) => {
  const scope = String(req.query.scope || '').trim().toLowerCase()
  const classId = String(req.query.classId || '').trim().toUpperCase()
  const flightId = String(req.query.flightId || '').trim().toUpperCase()
  const isAppScope = scope === 'app' || (!classId && !flightId)
  if (!isAppScope && (!classId || !flightId)) {
    return res.status(400).json({ error: 'classId and flightId required' })
  }

  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')
  res.flushHeaders?.()
  res.write(
    `event: connected\ndata: ${JSON.stringify(
      isAppScope ? { scope: 'app' } : { classId, flightId },
    )}\n\n`,
  )

  const key = isAppScope ? roomKey('*', 'APP') : roomKey(classId, flightId)
  if (!sseClients.has(key)) sseClients.set(key, new Set())
  sseClients.get(key).add(res)

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n')
    } catch {
      clearInterval(heartbeat)
    }
  }, 25000)

  req.on('close', () => {
    clearInterval(heartbeat)
    sseClients.get(key)?.delete(res)
  })
})

app.get('/api/standings', async (_req, res) => {
  try {
    const classIds = await listStandingClasses()
    const classes = []
    for (const classId of classIds) {
      classes.push(await getClassStandings(classId))
    }
    res.json({ classes })
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) })
  }
})

app.get('/api/standings/:classId', async (req, res) => {
  try {
    const classId = String(req.params.classId || '').trim().toUpperCase()
    const standings = await getClassStandings(classId)
    res.json({ standings })
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) })
  }
})

app.get('/api/sessions', async (_req, res) => {
  try {
    const sessions = await listSessions()
    res.json({ sessions })
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) })
  }
})

app.get('/api/sessions/:classId/:groupKey', async (req, res) => {
  try {
    const classId = String(req.params.classId || '').trim().toUpperCase()
    const groupKey = String(req.params.groupKey || '').trim()
    const session = await getSession(classId, groupKey)
    if (!session) return res.status(404).json({ error: 'No matrix loaded for that class group.' })
    res.json({ session })
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) })
  }
})

app.get('/api/sessions/:classId', async (req, res) => {
  try {
    const classId = String(req.params.classId || '').trim().toUpperCase()
    const session = await getSession(classId)
    if (!session) return res.status(404).json({ error: 'No matrix loaded for that class.' })
    res.json({ session })
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) })
  }
})

app.put('/api/sessions/:classId', async (req, res) => {
  try {
    const classId = String(req.params.classId || '').trim().toUpperCase()
    const workbook = req.body?.workbook
    if (!classId) return res.status(400).json({ error: 'classId required' })
    if (!workbook || !Array.isArray(workbook.flights) || workbook.flights.length === 0) {
      return res.status(400).json({ error: 'Workbook is missing flight rows.' })
    }
    const session = await putSession(classId, {
      fileName: String(req.body?.fileName || workbook.fileLabel || ''),
      workbook,
    })
    broadcastAll('session-updated', {
      classId,
      groupKey: session.groupKey,
      squadronIds: session.squadronIds,
      fileName: session.fileName,
      flightCount: session.flightCount,
    })
    res.json({ session })
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) })
  }
})

app.get('/api/records/:classId/:flightId', async (req, res) => {
  try {
    const classId = String(req.params.classId || '').trim().toUpperCase()
    const flightId = String(req.params.flightId || '').trim().toUpperCase()
    const records = await listRecords(classId, flightId)
    res.json({ records })
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) })
  }
})

app.get('/api/records/:classId/:flightId/:taskCode', async (req, res) => {
  try {
    const classId = String(req.params.classId || '').trim().toUpperCase()
    const flightId = String(req.params.flightId || '').trim().toUpperCase()
    const taskCode = String(req.params.taskCode || '').trim().toUpperCase()
    const pathKey = `${classId}/${flightId}/${taskCode}`
    const record = await getRecord(pathKey)
    res.json({ record })
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) })
  }
})

app.put('/api/records/:classId/:flightId/:taskCode', async (req, res) => {
  try {
    const classId = String(req.params.classId || '').trim().toUpperCase()
    const flightId = String(req.params.flightId || '').trim().toUpperCase()
    const taskCode = String(req.params.taskCode || '').trim().toUpperCase()
    const body = req.body && typeof req.body === 'object' ? req.body : {}
    const record = {
      ...body,
      path: `${classId}/${flightId}/${taskCode}`,
      classId,
      flightId,
      taskCode,
      updatedAt: new Date().toISOString(),
    }
    const saved = await putRecord(record)
    broadcast(classId, flightId, 'record-updated', { record: saved })
    res.json({ record: saved })
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) })
  }
})

app.delete('/api/records/:classId/:flightId/:taskCode', async (req, res) => {
  try {
    const classId = String(req.params.classId || '').trim().toUpperCase()
    const flightId = String(req.params.flightId || '').trim().toUpperCase()
    const taskCode = String(req.params.taskCode || '').trim().toUpperCase()
    const pathKey = `${classId}/${flightId}/${taskCode}`
    await deleteRecord(pathKey)
    broadcast(classId, flightId, 'record-deleted', { path: pathKey, taskCode })
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) })
  }
})

app.get('/api/students/:classId/:flightId', async (req, res) => {
  try {
    const classId = String(req.params.classId || '').trim().toUpperCase()
    const flightId = String(req.params.flightId || '').trim().toUpperCase()
    const roster = await getStudents(classId, flightId)
    res.json({ students: roster.students, loadouts: roster.loadouts })
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) })
  }
})

app.get('/api/export', async (_req, res) => {
  try {
    const data = await exportAllData()
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) })
  }
})

app.post('/api/restore', async (req, res) => {
  try {
    const result = await importAllData({
      sessions: req.body?.sessions,
      records: req.body?.records,
      students: req.body?.students,
    })
    broadcastAll('session-updated', { restored: true })
    res.json({ ok: true, ...result })
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) })
  }
})

app.post('/api/reset', async (req, res) => {
  try {
    const password = String(req.body?.password || '')
    if (password !== RESET_PASSWORD) {
      return res.status(403).json({ error: 'Incorrect reset password.' })
    }
    await resetAllData()
    broadcastAll('data-reset', { resetAt: new Date().toISOString() })
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) })
  }
})

app.put('/api/students/:classId/:flightId', async (req, res) => {
  try {
    const classId = String(req.params.classId || '').trim().toUpperCase()
    const flightId = String(req.params.flightId || '').trim().toUpperCase()
    const roster = await setStudents(
      classId,
      flightId,
      req.body?.students || [],
      Array.isArray(req.body?.loadouts) ? req.body.loadouts : null,
    )
    broadcast(classId, flightId, 'students-updated', {
      students: roster.students,
      loadouts: roster.loadouts,
    })
    res.json({ students: roster.students, loadouts: roster.loadouts })
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) })
  }
})

app.use(express.static(PUBLIC_DIR, { index: false, maxAge: '1h' }))
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api')) return next()
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'), (err) => {
    if (err) next(err)
  })
})

async function main() {
  const delays = [1000, 2000, 4000, 8000]
  for (let i = 0; ; i++) {
    try {
      await initDb()
      break
    } catch (err) {
      if (i >= delays.length) throw err
      console.error(`Database not ready (attempt ${i + 1}):`, err.message)
      await new Promise((r) => setTimeout(r, delays[i]))
    }
  }
  app.listen(PORT, () => {
    console.log(`PROJX listening on :${PORT}`)
  })
}

main().catch((err) => {
  console.error('Failed to start server', err)
  process.exit(1)
})
