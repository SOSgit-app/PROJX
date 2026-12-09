import * as XLSX from 'xlsx'
import { apiEnabled, apiExportAll } from './api.js'
import {
  APP_BACKUP_TYPE,
  APP_BACKUP_VERSION,
  formatDuration,
  listAllLocalRecords,
  listAllLocalStudents,
  normalizeResult,
} from './profile.js'
import { RUBRIC_CRITERIA, normalizeRubric, rubricLevelLabel } from './rubric.js'
import { listFullClassSessions } from './sessions.js'
import { SQUADRONS, squadronForFlightId } from './squadrons.js'

const TASK_HEADERS = [
  'Class',
  'Flight',
  'Students',
  'Phase',
  'Day',
  'Order',
  'Task',
  'Result',
  'Duration',
  'Communication',
  'Decision-Making',
  'Leadership',
  'Debrief',
  'Penalty Count',
  'Penalties',
  'Injury Count',
  'Injuries',
  'Last Updated',
]

const COMMENT_HEADERS = [
  'Class',
  'Squadron',
  'Flight',
  'Phase',
  'Day',
  'Order',
  'Task',
  'Type',
  'Student',
  'Comment',
  'Timer At',
  'Recorded At',
]

export async function gatherAppData() {
  if (apiEnabled()) return apiExportAll()
  const sessions = await listFullClassSessions()
  const records = await listAllLocalRecords()
  const students = listAllLocalStudents()
  return { sessions, records, students }
}

export async function downloadAppBackup() {
  const snapshot = await gatherAppData()
  const payload = {
    type: APP_BACKUP_TYPE,
    version: APP_BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    sessions: snapshot.sessions || [],
    records: snapshot.records || [],
    students: snapshot.students || [],
  }
  const stamp = payload.exportedAt.replace(/[:.]/g, '-').slice(0, 19)
  const filename = `PROJX-All-Data-${stamp}.json`
  triggerDownload(
    new Blob([`${JSON.stringify(payload, null, 2)}\n`], { type: 'application/json' }),
    filename,
  )
  return {
    filename,
    sessionCount: payload.sessions.length,
    taskCount: payload.records.length,
    rosterCount: payload.students.length,
  }
}

export async function downloadSquadronCsv() {
  const snapshot = await gatherAppData()
  const built = buildSquadronWorkbook(snapshot)
  if (!built.flightCount) {
    throw new Error('Load a class matrix first, then download the CSV.')
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const classPart = built.classIds.length ? built.classIds.join('-') : 'All'
  const filename = `PROJX-${classPart}-Squadron-Data-${stamp}.xlsx`
  const out = XLSX.write(built.workbook, { bookType: 'xlsx', type: 'array' })
  triggerDownload(
    new Blob([out], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    filename,
  )
  return {
    filename,
    classIds: built.classIds,
    squadronCount: built.squadronCount,
    flightCount: built.flightCount,
    commentCount: built.commentCount,
  }
}

function buildSquadronWorkbook(snapshot) {
  const sessions = Array.isArray(snapshot?.sessions) ? snapshot.sessions : []
  const records = Array.isArray(snapshot?.records) ? snapshot.records : []
  const students = Array.isArray(snapshot?.students) ? snapshot.students : []

  const recordMap = new Map()
  for (const record of records) {
    const key = recordKey(record.classId, record.flightId, record.taskCode)
    if (key) recordMap.set(key, record)
  }
  const studentMap = new Map()
  for (const row of students) {
    const key = flightKey(row.classId, row.flightId)
    if (key) studentMap.set(key, Array.isArray(row.students) ? row.students : [])
  }

  const flightsBySquadron = new Map()
  const classIds = new Set()
  let flightCount = 0
  for (const session of sessions) {
    const classId = String(session?.classId || '').trim().toUpperCase()
    const flights = Array.isArray(session?.workbook?.flights) ? session.workbook.flights : []
    if (classId) classIds.add(classId)
    for (const flight of flights) {
      const flightId = String(flight?.id || '').trim().toUpperCase()
      if (!flightId) continue
      const squadron = squadronForFlightId(flightId)
      const squadronId = squadron?.id || 'other'
      if (!flightsBySquadron.has(squadronId)) flightsBySquadron.set(squadronId, [])
      flightsBySquadron.get(squadronId).push({
        classId,
        flightId,
        displayId: flight.displayId || flightId,
        phase1: Array.isArray(flight.phase1) ? flight.phase1 : [],
        phase2: Array.isArray(flight.phase2) ? flight.phase2 : [],
        squadron,
        students: studentMap.get(flightKey(classId, flightId)) || [],
      })
      flightCount += 1
    }
  }

  for (const list of flightsBySquadron.values()) {
    list.sort((a, b) => {
      const classCmp = String(a.classId).localeCompare(String(b.classId))
      if (classCmp) return classCmp
      return String(a.flightId).localeCompare(String(b.flightId), undefined, { numeric: true })
    })
  }

  const wb = XLSX.utils.book_new()
  const squadronOrder = [
    ...SQUADRONS,
    { id: 'other', name: 'Other', unit: '', motto: '', prefix: '' },
  ]
  let squadronCount = 0
  let commentCount = 0
  const commentRows = [COMMENT_HEADERS]

  for (const squadron of squadronOrder) {
    const flights = flightsBySquadron.get(squadron.id) || []
    if (!flights.length) continue
    squadronCount += 1
    const sheetRows = [TASK_HEADERS]
    commentRows.push(emptyCommentRow())
    commentRows.push(bannerCommentRow(squadron.name.toUpperCase()))

    for (const flight of flights) {
      const roster = (flight.students || [])
        .map((s) => String(s?.name || '').trim())
        .filter(Boolean)
        .join('; ')
      const tasks = [
        ...flight.phase1.map((task, index) => ({
          ...task,
          phase: 'Phase I',
          day: 'Day 1',
          sort: index,
        })),
        ...flight.phase2.map((task, index) => ({
          ...task,
          phase: 'Phase II',
          day: 'Day 2',
          sort: index,
        })),
      ]

      commentRows.push(bannerCommentRow(`Flight ${flight.displayId || flight.flightId}`))
      let flightComments = 0

      for (const task of tasks) {
        const taskCode = String(task.task || '').trim().toUpperCase()
        const record = recordMap.get(recordKey(flight.classId, flight.flightId, taskCode))
        const result = normalizeResult(record?.result)
        const resultLabel =
          result === 'complete'
            ? 'Complete'
            : result === 'incomplete'
              ? 'Incomplete'
              : 'Not graded'
        const rubric = normalizeRubric(record?.rubric)
        const penalties = Array.isArray(record?.penalties) ? record.penalties : []
        const injuries = Array.isArray(record?.injuries) ? record.injuries : []
        const studentComments = Array.isArray(record?.studentComments)
          ? record.studentComments
          : Array.isArray(record?.comments)
            ? record.comments
            : []
        const operationalComments = Array.isArray(record?.operationalComments)
          ? record.operationalComments
          : []

        sheetRows.push([
          flight.classId,
          flight.displayId || flight.flightId,
          roster,
          task.phase,
          task.day,
          task.order ?? '',
          taskCode,
          resultLabel,
          formatDuration(record?.durationMs),
          ...RUBRIC_CRITERIA.map((c) => rubricLevelLabel(rubric[c.id]) || ''),
          penalties.length,
          penalties.map((p) => String(p.text || '').trim()).filter(Boolean).join('; '),
          injuries.length,
          injuries.map(formatInjury).filter(Boolean).join('; '),
          formatStamp(record?.updatedAt),
        ])

        studentComments.forEach((comment) => {
          flightComments += 1
          commentCount += 1
          commentRows.push([
            flight.classId,
            squadron.name,
            flight.displayId || flight.flightId,
            task.phase,
            task.day,
            task.order ?? '',
            taskCode,
            'Student',
            comment.studentName || 'Whole flight',
            comment.text || '',
            formatTimerStamp(comment.timerMs),
            formatStamp(comment.recordedAt),
          ])
        })
        operationalComments.forEach((comment) => {
          flightComments += 1
          commentCount += 1
          commentRows.push([
            flight.classId,
            squadron.name,
            flight.displayId || flight.flightId,
            task.phase,
            task.day,
            task.order ?? '',
            taskCode,
            'Operational',
            '',
            comment.text || '',
            formatTimerStamp(comment.timerMs),
            formatStamp(comment.recordedAt),
          ])
        })
      }

      if (!flightComments) {
        commentRows.push([
          flight.classId,
          squadron.name,
          flight.displayId || flight.flightId,
          '',
          '',
          '',
          '',
          '',
          '',
          'No comments recorded',
          '',
          '',
        ])
      }
      commentRows.push(emptyCommentRow())
      sheetRows.push(Array(TASK_HEADERS.length).fill(''))
    }

    const sheet = XLSX.utils.aoa_to_sheet(sheetRows)
    sheet['!cols'] = colWidths([10, 10, 28, 10, 8, 8, 10, 12, 10, 16, 16, 12, 12, 12, 40, 12, 40, 22])
    XLSX.utils.book_append_sheet(wb, sheet, sheetName(squadron.name))
  }

  if (commentRows.length === 1) {
    commentRows.push(emptyCommentRow())
    commentRows.push([
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      'No comments recorded',
      '',
      '',
    ])
  }
  const commentsSheet = XLSX.utils.aoa_to_sheet(commentRows)
  commentsSheet['!cols'] = colWidths([10, 14, 10, 10, 8, 8, 10, 14, 18, 70, 12, 22])
  XLSX.utils.book_append_sheet(wb, commentsSheet, 'Comments')

  return {
    workbook: wb,
    classIds: [...classIds],
    squadronCount,
    flightCount,
    commentCount,
  }
}

function recordKey(classId, flightId, taskCode) {
  const cls = String(classId || '').trim().toUpperCase()
  const flt = String(flightId || '').trim().toUpperCase()
  const task = String(taskCode || '').trim().toUpperCase()
  if (!cls || !flt || !task) return ''
  return `${cls}::${flt}::${task}`
}

function flightKey(classId, flightId) {
  const cls = String(classId || '').trim().toUpperCase()
  const flt = String(flightId || '').trim().toUpperCase()
  if (!cls || !flt) return ''
  return `${cls}::${flt}`
}

function formatInjury(injury) {
  const severity =
    injury?.severity === 'major' ? 'Major' : injury?.severity === 'minor' ? 'Minor' : 'Injury'
  const who = String(injury?.studentName || '').trim()
  const note = String(injury?.note || '').trim()
  return [severity, who, note].filter(Boolean).join(': ')
}

function formatTimerStamp(ms) {
  if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) return formatDuration(ms)
  return ''
}

function formatStamp(iso) {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleString()
  } catch {
    return String(iso)
  }
}

function emptyCommentRow() {
  return Array(COMMENT_HEADERS.length).fill('')
}

function bannerCommentRow(label) {
  const row = emptyCommentRow()
  row[0] = label
  return row
}

function sheetName(name) {
  const cleaned = String(name || 'Sheet').replace(/[:\\/?*[\]]/g, ' ').trim()
  return (cleaned || 'Sheet').slice(0, 31)
}

function colWidths(widths) {
  return widths.map((wch) => ({ wch }))
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}
