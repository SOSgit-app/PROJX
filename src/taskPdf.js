import {
  formatDuration,
  getFlightLoadouts,
  getFlightStudents,
  getLoadoutForTask,
  listFlightRecords,
  normalizeResult,
} from './profile.js'
import {
  RUBRIC_CRITERIA,
  RUBRIC_LEVELS,
  normalizeRubric,
} from './rubric.js'
import { findNotetaker, normalizeTaskCode } from './notetakers.js'

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function asset(path) {
  const base = import.meta.env.BASE_URL || '/'
  return `${base}${String(path || '').replace(/^\//, '')}`
}

function resultLabel(result) {
  const normalized = normalizeResult(result)
  if (normalized === 'complete') return 'Complete'
  if (normalized === 'incomplete') return 'Incomplete'
  return 'Not graded'
}

function formatTimerAt(entry) {
  if (typeof entry?.timerMs === 'number' && Number.isFinite(entry.timerMs) && entry.timerMs >= 0) {
    return `Timer ${formatDuration(entry.timerMs)}`
  }
  return 'Timer —'
}

function injuryLabel(injury) {
  const severity =
    injury?.severity === 'major' ? 'Major injury' : injury?.severity === 'minor' ? 'Minor injury' : 'Injury'
  const haynes =
    injury?.haynesCalled === 'yes'
      ? 'HAYNES called: Yes'
      : injury?.haynesCalled === 'no'
        ? 'HAYNES called: No'
        : ''
  return [severity, haynes, injury?.note || ''].filter(Boolean).join(' · ')
}

function renderPrintTaskPage({
  classId,
  displayId,
  squadron,
  phaseLabel,
  dayLabel,
  task,
  record,
  students,
  loadout,
}) {
  const code = normalizeTaskCode(task.task) || task.task
  const note = findNotetaker(task.task)
  const result = normalizeResult(record?.result)
  const elapsed = record?.durationMs ?? record?.timerAccumulatedMs ?? 0
  const penalties = Array.isArray(record?.penalties) ? record.penalties : []
  const studentComments = Array.isArray(record?.studentComments)
    ? record.studentComments
    : Array.isArray(record?.comments)
      ? record.comments
      : []
  const operationalComments = Array.isArray(record?.operationalComments)
    ? record.operationalComments
    : []
  const injuries = Array.isArray(record?.injuries) ? record.injuries : []
  const rubric = normalizeRubric(record?.rubric)
  const leader = students.find((s) => s.id === loadout?.leaderId)
  const group = (loadout?.studentIds || [])
    .map((id) => students.find((s) => s.id === id)?.name)
    .filter(Boolean)

  const headerCells = RUBRIC_LEVELS.map(
    (level) => `<th scope="col">${escapeHtml(level.label)}</th>`,
  ).join('')
  const rubricRows = RUBRIC_CRITERIA.map((criterion) => {
    const selected = rubric[criterion.id]
    const cells = RUBRIC_LEVELS.map((level) => {
      const marked = selected === level.id
      return `<td><span class="rubric-cell-btn${marked ? ' is-marked' : ''}"><span class="rubric-mark">${
        marked ? '✓' : ''
      }</span></span></td>`
    }).join('')
    return `<tr><th scope="row">${escapeHtml(criterion.label)}</th>${cells}</tr>`
  }).join('')

  const recordedList = (items) =>
    items.length
      ? `<ul class="recorded-list">${items.join('')}</ul>`
      : `<p class="empty-phase">None recorded</p>`

  return `
    <article class="task-print-page">
      <div class="task-screen">
        <section class="task-section task-section-hero">
          <div class="task-screen-hero">
            ${
              squadron?.logo
                ? `<img src="${asset(squadron.logo)}" alt="" />`
                : ''
            }
            <div>
              <span class="eyebrow" style="color:var(--af-gold);font-family:var(--font-display);letter-spacing:.22em;text-transform:uppercase;font-size:.8rem;font-weight:600">Flight ${escapeHtml(displayId)} · ${escapeHtml(phaseLabel)} · ${escapeHtml(dayLabel)}</span>
              <h1 class="task-title">
                <span class="task-title-code">Task ${escapeHtml(code)}</span>
                ${
                  note?.title
                    ? `<span class="task-title-name">${escapeHtml(note.title)}</span>`
                    : ''
                }
              </h1>
              <p class="sub">Order ${task.order ?? '—'} · Class ${escapeHtml(classId)}</p>
              ${
                group.length
                  ? `<p class="task-loadout-line"><strong>Loadout</strong>${
                      leader ? ` · Leader ${escapeHtml(leader.name)}` : ''
                    } · ${escapeHtml(group.join(', '))}</p>`
                  : ''
              }
            </div>
          </div>
        </section>

        <section class="task-section task-section-center">
          <p class="grade-label">Task timer</p>
          <p class="timer-display">${escapeHtml(formatDuration(elapsed))}</p>
        </section>

        <section class="task-section task-section-center">
          <p class="grade-label">Instructor result</p>
          <p class="grade-current is-${result || 'none'}">${escapeHtml(resultLabel(result))}</p>
        </section>

        <section class="task-section">
          <p class="grade-label">Penalties</p>
          ${recordedList(
            penalties.map(
              (p) =>
                `<li class="recorded-item recorded-penalty">
                  <div class="recorded-item-main">
                    <strong>Penalty</strong> · ${escapeHtml(p.text || '')}
                    <span class="recorded-when">${escapeHtml(formatTimerAt(p))}</span>
                  </div>
                </li>`,
            ),
          )}
        </section>

        <section class="task-section">
          <p class="grade-label">Rubric</p>
          <div class="rubric-scroll">
            <table class="rubric-table">
              <thead>
                <tr>
                  <th scope="col" class="rubric-corner"></th>
                  ${headerCells}
                </tr>
              </thead>
              <tbody>${rubricRows}</tbody>
            </table>
          </div>
        </section>

        <section class="task-section">
          <p class="grade-label">Student Related Comments</p>
          ${recordedList(
            studentComments.map(
              (c, i) =>
                `<li class="recorded-item recorded-comment">
                  <div class="recorded-item-main">
                    <strong>Comment ${i + 1}</strong> · <em class="comment-student-tag">${escapeHtml(
                      c.studentName || 'Whole flight',
                    )}</em>
                    <p class="recorded-comment-text">${escapeHtml(c.text || '')}</p>
                    <span class="recorded-when">${escapeHtml(formatTimerAt(c))}</span>
                  </div>
                </li>`,
            ),
          )}
        </section>

        <section class="task-section">
          <p class="grade-label">Operational/Equipment Comments</p>
          ${recordedList(
            operationalComments.map(
              (c, i) =>
                `<li class="recorded-item recorded-comment">
                  <div class="recorded-item-main">
                    <strong>Comment ${i + 1}</strong>
                    <p class="recorded-comment-text">${escapeHtml(c.text || '')}</p>
                    <span class="recorded-when">${escapeHtml(formatTimerAt(c))}</span>
                  </div>
                </li>`,
            ),
          )}
        </section>

        <section class="task-section">
          <p class="grade-label">Injury</p>
          ${recordedList(
            injuries.map(
              (inj) =>
                `<li class="recorded-item">
                  <div class="recorded-item-main">
                    <strong>${escapeHtml(inj.studentName || 'Injury')}</strong> · ${escapeHtml(
                      injuryLabel(inj),
                    )}
                    <span class="recorded-when">${escapeHtml(formatTimerAt(inj))}</span>
                  </div>
                </li>`,
            ),
          )}
        </section>
      </div>
    </article>
  `
}

export async function downloadPhasePdf({
  classId,
  flightId,
  displayId,
  squadron,
  phase = '1',
  phase1 = [],
  phase2 = [],
}) {
  const phaseKey = String(phase) === '2' ? '2' : '1'
  const phaseLabel = phaseKey === '2' ? 'Phase II' : 'Phase I'
  const dayLabel = phaseKey === '2' ? 'Day 2' : 'Day 1'
  const tasks = phaseKey === '2' ? phase2 : phase1
  if (!tasks.length) throw new Error('No tasks in that phase.')

  const [{ jsPDF }, html2canvasMod] = await Promise.all([import('jspdf'), import('html2canvas')])
  const html2canvas = html2canvasMod.default
  const records = await listFlightRecords(classId, flightId)
  const byTask = new Map(records.map((r) => [String(r.taskCode || '').toUpperCase(), r]))
  const students = getFlightStudents(classId, flightId)
  const loadouts = getFlightLoadouts(classId, flightId)
  const bg = getComputedStyle(document.body).backgroundColor || '#001428'

  const host = document.createElement('div')
  host.className = 'task-print-host'
  host.setAttribute('aria-hidden', 'true')
  document.body.appendChild(host)

  const pdf = new jsPDF({ unit: 'pt', format: 'letter', orientation: 'portrait' })
  const pageWidth = pdf.internal.pageSize.getWidth()
  const pageHeight = pdf.internal.pageSize.getHeight()

  try {
    for (let i = 0; i < tasks.length; i += 1) {
      const task = tasks[i]
      const code = String(task.task || '').toUpperCase()
      const page = document.createElement('div')
      page.innerHTML = renderPrintTaskPage({
        classId,
        displayId,
        squadron,
        phaseLabel,
        dayLabel,
        task,
        record: byTask.get(code),
        students,
        loadout: loadouts.find((item) => item.taskCode === code) || getLoadoutForTask(classId, flightId, code),
      })
      host.appendChild(page)
      const target = page.firstElementChild
      const canvas = await html2canvas(target, {
        scale: 2,
        backgroundColor: bg,
        useCORS: true,
        logging: false,
        windowWidth: 800,
      })
      const img = canvas.toDataURL('image/jpeg', 0.92)
      const ratio = Math.min(pageWidth / canvas.width, pageHeight / canvas.height)
      const w = canvas.width * ratio
      const h = canvas.height * ratio
      if (i > 0) pdf.addPage()
      pdf.addImage(img, 'JPEG', (pageWidth - w) / 2, 0, w, h)
      page.remove()
    }
  } finally {
    host.remove()
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const filename = `PROJX-${classId}-Flight${displayId || flightId}-${phaseLabel.replace(/\s+/g, '')}-${stamp}.pdf`
  return {
    filename,
    blob: pdf.output('blob'),
    phase: phaseLabel,
    taskCount: tasks.length,
    classId,
    flightId,
  }
}

function isAppleTouchDevice() {
  const ua = navigator.userAgent || ''
  if (/iPad|iPhone|iPod/i.test(ua)) return true
  return navigator.platform === 'MacIntel' && Number(navigator.maxTouchPoints || 0) > 1
}

/** iOS ignores <a download> and opens a PDF tab; share needs a fresh tap after generation. */
export function pdfSaveNeedsGesture() {
  return isAppleTouchDevice()
}

export async function savePdfFile(blob, filename) {
  const name = String(filename || 'ProjectX.pdf')
  const file = new File([blob], name, { type: 'application/pdf' })
  const shareData = { files: [file], title: name }

  if (isAppleTouchDevice() && typeof navigator.share === 'function') {
    const canShareFiles =
      typeof navigator.canShare !== 'function' || navigator.canShare({ files: [file] })
    if (canShareFiles) {
      try {
        await navigator.share(shareData)
        return 'shared'
      } catch (err) {
        if (err?.name === 'AbortError') return 'cancelled'
        throw err
      }
    }
  }

  if (typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: name,
        types: [{ description: 'PDF', accept: { 'application/pdf': ['.pdf'] } }],
      })
      const writable = await handle.createWritable()
      await writable.write(blob)
      await writable.close()
      return 'saved'
    } catch (err) {
      if (err?.name === 'AbortError') return 'cancelled'
    }
  }

  const downloadBlob = new Blob([blob], { type: 'application/octet-stream' })
  const url = URL.createObjectURL(downloadBlob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.rel = 'noopener'
  a.target = '_self'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return 'downloaded'
}
