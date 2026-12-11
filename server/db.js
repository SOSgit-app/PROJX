import pg from 'pg'

const { Pool, Client } = pg
const EVENT_CHANNEL = 'projx_events'

function buildPoolConfig() {
  const connectionName = process.env.INSTANCE_CONNECTION_NAME
  const user = process.env.DB_USER || 'projx'
  const password = process.env.DB_PASSWORD
  const database = process.env.DB_NAME || 'projx'
  const host = process.env.DB_HOST
  const port = Number(process.env.DB_PORT || 5432)

  const poolOpts = {
    max: Number(process.env.DB_POOL_MAX || 5),
    idleTimeoutMillis: 300000,
    connectionTimeoutMillis: 10000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
  }

  if (process.env.DATABASE_URL) {
    return {
      ...poolOpts,
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DB_SSL === '1' ? { rejectUnauthorized: false } : undefined,
    }
  }

  // Cloud Run + Cloud SQL Unix socket
  if (connectionName) {
    return {
      ...poolOpts,
      user,
      password,
      database,
      host: `/cloudsql/${connectionName}`,
    }
  }

  return {
    ...poolOpts,
    user,
    password: password || 'projx',
    database,
    host: host || '127.0.0.1',
    port,
  }
}

export const pool = new Pool(buildPoolConfig())

function isTransientDbError(err) {
  const msg = String(err?.message || err || '')
  const code = String(err?.code || '')
  return (
    /rate exceeded|too many clients|remaining connection slots|timeout|ECONNRESET|ECONNREFUSED|connection terminated|Client has encountered a connection error|57P01|53300/i.test(
      msg,
    ) || ['53300', '57P01', '08000', '08003', '08006', '40001'].includes(code)
  )
}

const originalQuery = pool.query.bind(pool)
pool.query = async function queryWithRetry(text, params) {
  let lastErr
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await originalQuery(text, params)
    } catch (err) {
      lastErr = err
      if (!isTransientDbError(err) || attempt === 4) throw err
      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt))
    }
  }
  throw lastErr
}

export async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS task_records (
      path TEXT PRIMARY KEY,
      class_id TEXT NOT NULL,
      flight_id TEXT NOT NULL,
      task_code TEXT NOT NULL,
      payload JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `)
  await pool.query(`
    CREATE INDEX IF NOT EXISTS task_records_class_flight_idx
      ON task_records (class_id, flight_id);
  `)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS flight_students (
      class_id TEXT NOT NULL,
      flight_id TEXT NOT NULL,
      students JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (class_id, flight_id)
    );
  `)
  await pool.query(`
    ALTER TABLE flight_students
    ADD COLUMN IF NOT EXISTS loadouts JSONB NOT NULL DEFAULT '[]'::jsonb
  `)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS class_sessions (
      class_id TEXT PRIMARY KEY,
      file_name TEXT,
      flight_count INTEGER NOT NULL DEFAULT 0,
      workbook JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS class_matrices (
      class_id TEXT NOT NULL,
      group_key TEXT NOT NULL,
      file_name TEXT,
      flight_count INTEGER NOT NULL DEFAULT 0,
      squadron_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
      workbook JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (class_id, group_key)
    );
  `)
  await migrateLegacyClassSessions()
}

const SQUADRON_PREFIXES = [
  { id: 'knights', prefix: 'A' },
  { id: 'bulls', prefix: 'B' },
  { id: 'centurions', prefix: 'C' },
  { id: 'tigers', prefix: 'F' },
]

function squadronIdsFromWorkbook(workbook) {
  const present = new Set()
  for (const flight of workbook?.flights || []) {
    const letter = String(flight?.id || '').trim().charAt(0).toUpperCase()
    const match = SQUADRON_PREFIXES.find((s) => s.prefix === letter)
    if (match) present.add(match.id)
  }
  return SQUADRON_PREFIXES.filter((s) => present.has(s.id)).map((s) => s.id)
}

function groupKeyFromSquadronIds(ids) {
  return (ids || []).join('-') || 'all'
}

function mapMatrixRow(row) {
  if (!row) return null
  const squadronIds = Array.isArray(row.squadron_ids) ? row.squadron_ids : []
  return {
    classId: row.class_id,
    groupKey: row.group_key,
    fileName: row.file_name || '',
    flightCount: Number(row.flight_count) || 0,
    squadronIds,
    workbook: row.workbook,
    updatedAt: row.updated_at,
  }
}

async function migrateLegacyClassSessions() {
  const { rows } = await pool.query(
    `SELECT class_id, file_name, flight_count, workbook, updated_at FROM class_sessions`,
  )
  for (const row of rows) {
    const squadronIds = squadronIdsFromWorkbook(row.workbook)
    const groupKey = groupKeyFromSquadronIds(squadronIds)
    await pool.query(
      `
      INSERT INTO class_matrices (class_id, group_key, file_name, flight_count, squadron_ids, workbook, updated_at)
      VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)
      ON CONFLICT (class_id, group_key) DO NOTHING
      `,
      [
        row.class_id,
        groupKey,
        row.file_name || '',
        Number(row.flight_count) || 0,
        JSON.stringify(squadronIds),
        JSON.stringify(row.workbook || {}),
        row.updated_at,
      ],
    )
  }
}

export async function getRecord(path) {
  const { rows } = await pool.query(
    `SELECT payload FROM task_records WHERE path = $1`,
    [path],
  )
  return rows[0]?.payload || null
}

export async function putRecord(record) {
  const path = record.path
  const classId = record.classId
  const flightId = record.flightId
  const taskCode = record.taskCode
  await pool.query(
    `
    INSERT INTO task_records (path, class_id, flight_id, task_code, payload, updated_at)
    VALUES ($1, $2, $3, $4, $5::jsonb, NOW())
    ON CONFLICT (path) DO UPDATE SET
      class_id = EXCLUDED.class_id,
      flight_id = EXCLUDED.flight_id,
      task_code = EXCLUDED.task_code,
      payload = EXCLUDED.payload,
      updated_at = NOW()
    `,
    [path, classId, flightId, taskCode, JSON.stringify(record)],
  )
  return record
}

export async function deleteRecord(path) {
  await pool.query(`DELETE FROM task_records WHERE path = $1`, [path])
}

export async function listRecords(classId, flightId = null) {
  const params = [classId]
  let sql = `SELECT payload FROM task_records WHERE class_id = $1`
  if (flightId) {
    params.push(flightId)
    sql += ` AND flight_id = $2`
  }
  sql += ` ORDER BY task_code`
  const { rows } = await pool.query(sql, params)
  return rows.map((r) => r.payload)
}

export async function getStudents(classId, flightId) {
  const { rows } = await pool.query(
    `SELECT students, loadouts FROM flight_students WHERE class_id = $1 AND flight_id = $2`,
    [classId, flightId],
  )
  return {
    students: Array.isArray(rows[0]?.students) ? rows[0].students : [],
    loadouts: Array.isArray(rows[0]?.loadouts) ? rows[0].loadouts : [],
  }
}

export async function setStudents(classId, flightId, students, loadouts = null) {
  const list = Array.isArray(students) ? students : []
  const groups = Array.isArray(loadouts) ? loadouts : null
  if (groups) {
    await pool.query(
      `
      INSERT INTO flight_students (class_id, flight_id, students, loadouts, updated_at)
      VALUES ($1, $2, $3::jsonb, $4::jsonb, NOW())
      ON CONFLICT (class_id, flight_id) DO UPDATE SET
        students = EXCLUDED.students,
        loadouts = EXCLUDED.loadouts,
        updated_at = NOW()
      `,
      [classId, flightId, JSON.stringify(list), JSON.stringify(groups)],
    )
    return { students: list, loadouts: groups }
  }
  await pool.query(
    `
    INSERT INTO flight_students (class_id, flight_id, students, updated_at)
    VALUES ($1, $2, $3::jsonb, NOW())
    ON CONFLICT (class_id, flight_id) DO UPDATE SET
      students = EXCLUDED.students,
      updated_at = NOW()
    `,
    [classId, flightId, JSON.stringify(list)],
  )
  const current = await getStudents(classId, flightId)
  return { students: list, loadouts: current.loadouts }
}

export async function listSessions() {
  const { rows } = await pool.query(
    `SELECT class_id, group_key, file_name, flight_count, squadron_ids, updated_at
     FROM class_matrices
     ORDER BY class_id, group_key`,
  )
  return rows.map((row) => {
    const mapped = mapMatrixRow(row)
    delete mapped.workbook
    return mapped
  })
}

export async function getSession(classId, groupKey = null) {
  if (groupKey) {
    const { rows } = await pool.query(
      `SELECT class_id, group_key, file_name, flight_count, squadron_ids, workbook, updated_at
       FROM class_matrices
       WHERE class_id = $1 AND group_key = $2`,
      [classId, groupKey],
    )
    return mapMatrixRow(rows[0])
  }
  const { rows } = await pool.query(
    `SELECT class_id, group_key, file_name, flight_count, squadron_ids, workbook, updated_at
     FROM class_matrices
     WHERE class_id = $1
     ORDER BY group_key`,
    [classId],
  )
  if (rows.length === 1) return mapMatrixRow(rows[0])
  return null
}

export async function putSession(classId, { fileName, workbook }) {
  const flights = Array.isArray(workbook?.flights) ? workbook.flights : []
  const flightCount = flights.length
  const squadronIds = squadronIdsFromWorkbook(workbook)
  const groupKey = groupKeyFromSquadronIds(squadronIds)
  await pool.query(
    `
    INSERT INTO class_matrices (class_id, group_key, file_name, flight_count, squadron_ids, workbook, updated_at)
    VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, NOW())
    ON CONFLICT (class_id, group_key) DO UPDATE SET
      file_name = EXCLUDED.file_name,
      flight_count = EXCLUDED.flight_count,
      squadron_ids = EXCLUDED.squadron_ids,
      workbook = EXCLUDED.workbook,
      updated_at = NOW()
    `,
    [classId, groupKey, fileName || '', flightCount, JSON.stringify(squadronIds), JSON.stringify(workbook)],
  )
  return {
    classId,
    groupKey,
    fileName: fileName || '',
    flightCount,
    squadronIds,
    workbook,
    updatedAt: new Date().toISOString(),
  }
}

function emptySquadronStat(id) {
  return {
    id,
    flights: 0,
    tasks: 0,
    complete: 0,
    incomplete: 0,
  }
}

function ensureSquadronStat(map, id) {
  if (!map.has(id)) map.set(id, emptySquadronStat(id))
  return map.get(id)
}

function scheduledTaskCodes(list) {
  return new Set(
    (Array.isArray(list) ? list : [])
      .map((item) => String(item?.task || '').trim().toUpperCase())
      .filter(Boolean),
  )
}

function countResult(bucket, result) {
  if (result === 'complete' || result === 'pass') bucket.complete += 1
  else if (result === 'incomplete' || result === 'fail') bucket.incomplete += 1
}

function finalizeStandingsMap(stats) {
  return SQUADRON_PREFIXES.map((s) => stats.get(s.id))
    .filter(Boolean)
    .map((s) => {
      const graded = s.complete + s.incomplete
      const remaining = Math.max(0, s.tasks - graded)
      const completePct = s.tasks ? Math.round((s.complete / s.tasks) * 1000) / 10 : 0
      const incompletePct = s.tasks ? Math.round((s.incomplete / s.tasks) * 1000) / 10 : 0
      const remainingPct = s.tasks ? Math.round((remaining / s.tasks) * 1000) / 10 : 0
      return {
        ...s,
        remaining,
        graded,
        completePct,
        incompletePct,
        remainingPct,
      }
    })
}

export async function getClassStandings(classId) {
  const { rows } = await pool.query(
    `SELECT workbook FROM class_matrices WHERE class_id = $1`,
    [classId],
  )
  const views = {
    all: new Map(),
    phase1: new Map(),
    phase2: new Map(),
  }
  const flightMeta = new Map()

  for (const row of rows) {
    for (const flight of row.workbook?.flights || []) {
      const flightId = String(flight?.id || '').trim().toUpperCase()
      const letter = flightId.charAt(0)
      const match = SQUADRON_PREFIXES.find((s) => s.prefix === letter)
      if (!match || !flightId) continue
      const phase1Codes = scheduledTaskCodes(flight.phase1)
      const phase2Codes = scheduledTaskCodes(flight.phase2)
      flightMeta.set(flightId, {
        squadronId: match.id,
        phase1: phase1Codes,
        phase2: phase2Codes,
      })
      const p1Tasks = (flight.phase1 || []).length
      const p2Tasks = (flight.phase2 || []).length
      const allBucket = ensureSquadronStat(views.all, match.id)
      const p1Bucket = ensureSquadronStat(views.phase1, match.id)
      const p2Bucket = ensureSquadronStat(views.phase2, match.id)
      allBucket.flights += 1
      p1Bucket.flights += 1
      p2Bucket.flights += 1
      allBucket.tasks += p1Tasks + p2Tasks
      p1Bucket.tasks += p1Tasks
      p2Bucket.tasks += p2Tasks
    }
  }

  const records = await listRecords(classId)
  for (const rec of records) {
    const flightId = String(rec?.flightId || '').trim().toUpperCase()
    const meta = flightMeta.get(flightId)
    let squadronId = meta?.squadronId
    if (!squadronId) {
      squadronId = SQUADRON_PREFIXES.find((s) => s.prefix === flightId.charAt(0))?.id
    }
    if (!squadronId) continue
    const result = rec?.result
    countResult(ensureSquadronStat(views.all, squadronId), result)
    const code = String(rec?.taskCode || '').trim().toUpperCase()
    if (meta?.phase1.has(code)) countResult(ensureSquadronStat(views.phase1, squadronId), result)
    else if (meta?.phase2.has(code)) countResult(ensureSquadronStat(views.phase2, squadronId), result)
  }

  const squadrons = finalizeStandingsMap(views.all)
  return {
    classId,
    squadrons,
    views: {
      all: squadrons,
      phase1: finalizeStandingsMap(views.phase1),
      phase2: finalizeStandingsMap(views.phase2),
    },
  }
}

export async function listStandingClasses() {
  const { rows } = await pool.query(
    `SELECT DISTINCT class_id FROM class_matrices ORDER BY class_id`,
  )
  return rows.map((row) => row.class_id)
}

export async function exportAllData() {
  const [matrices, records, students] = await Promise.all([
    pool.query(
      `SELECT class_id, group_key, file_name, flight_count, squadron_ids, workbook, updated_at
       FROM class_matrices
       ORDER BY class_id, group_key`,
    ),
    pool.query(
      `SELECT payload FROM task_records
       ORDER BY class_id, flight_id, task_code`,
    ),
    pool.query(
      `SELECT class_id, flight_id, students, loadouts FROM flight_students
       ORDER BY class_id, flight_id`,
    ),
  ])
  return {
    sessions: matrices.rows.map(mapMatrixRow),
    records: records.rows.map((row) => row.payload).filter(Boolean),
    students: students.rows.map((row) => ({
      classId: row.class_id,
      flightId: row.flight_id,
      students: Array.isArray(row.students) ? row.students : [],
      loadouts: Array.isArray(row.loadouts) ? row.loadouts : [],
    })),
  }
}

export async function importAllData({ sessions = [], records = [], students = [] } = {}) {
  let sessionCount = 0
  let recordCount = 0
  let rosterCount = 0
  for (const session of sessions) {
    const classId = String(session?.classId || '').trim().toUpperCase()
    if (!classId || !session?.workbook?.flights?.length) continue
    await putSession(classId, {
      fileName: String(session.fileName || session.workbook.fileLabel || ''),
      workbook: session.workbook,
    })
    sessionCount += 1
  }
  for (const raw of records) {
    const classId = String(raw?.classId || '').trim().toUpperCase()
    const flightId = String(raw?.flightId || '').trim().toUpperCase()
    const taskCode = String(raw?.taskCode || '').trim().toUpperCase()
    if (!classId || !flightId || !taskCode) continue
    await putRecord({
      ...raw,
      path: `${classId}/${flightId}/${taskCode}`,
      classId,
      flightId,
      taskCode,
    })
    recordCount += 1
  }
  for (const row of students) {
    const classId = String(row?.classId || '').trim().toUpperCase()
    const flightId = String(row?.flightId || '').trim().toUpperCase()
    if (!classId || !flightId) continue
    await setStudents(classId, flightId, row.students || [], row.loadouts || [])
    rosterCount += 1
  }
  return { sessionCount, recordCount, rosterCount }
}

export async function resetAllData() {
  await pool.query(
    `TRUNCATE TABLE task_records, flight_students, class_sessions, class_matrices`,
  )
}

export async function healthCheck() {
  await pool.query('SELECT 1')
}

export async function publishEvent(payload) {
  const body = JSON.stringify(payload || {})
  if (body.length > 7900) {
    throw new Error('Live event payload is too large to publish.')
  }
  await pool.query('SELECT pg_notify($1, $2)', [EVENT_CHANNEL, body])
}

function clientConfig() {
  const cfg = { ...buildPoolConfig() }
  delete cfg.max
  delete cfg.idleTimeoutMillis
  delete cfg.connectionTimeoutMillis
  return cfg
}

export function startEventListener(onEvent) {
  let stopped = false
  let client = null
  let retry = 1000
  let timer = null

  const schedule = () => {
    if (stopped || timer) return
    timer = setTimeout(() => {
      timer = null
      void connect()
    }, retry)
  }

  const connect = async () => {
    if (stopped) return
    try {
      await client?.end().catch(() => {})
      client = new Client(clientConfig())
      client.on('error', () => {})
      client.on('end', () => {
        if (stopped) return
        retry = Math.min(retry * 2, 15000)
        schedule()
      })
      client.on('notification', (msg) => {
        if (msg.channel !== EVENT_CHANNEL || !msg.payload) return
        try {
          onEvent(JSON.parse(msg.payload))
        } catch {
          /* ignore malformed payloads */
        }
      })
      await client.connect()
      await client.query(`LISTEN ${EVENT_CHANNEL}`)
      retry = 1000
    } catch (err) {
      console.error('Live event listener reconnecting:', err.message)
      retry = Math.min(retry * 2, 15000)
      schedule()
    }
  }

  void connect()
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
    client?.end().catch(() => {})
  }
}
