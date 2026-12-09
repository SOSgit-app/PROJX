import { apiEnabled, apiGetStandings } from './api.js'
import { SQUADRONS } from './squadrons.js'

export function decorateSquadronStanding(row) {
  const meta = SQUADRONS.find((s) => s.id === row.id)
  const tasks = Number(row.tasks) || 0
  const complete = Number(row.complete) || 0
  const incomplete = Number(row.incomplete) || 0
  const remaining = Math.max(0, tasks - complete - incomplete)
  return {
    ...row,
    name: meta?.name || row.id,
    unit: meta?.unit || '',
    logo: meta?.logo || '',
    accent: meta?.accent || '#c5b358',
    tasks,
    complete,
    incomplete,
    remaining,
    completePct: tasks ? Math.round((complete / tasks) * 1000) / 10 : 0,
    incompletePct: tasks ? Math.round((incomplete / tasks) * 1000) / 10 : 0,
    remainingPct: tasks ? Math.round((remaining / tasks) * 1000) / 10 : 0,
  }
}

export function rankSquadrons(squadrons) {
  return [...squadrons].sort((a, b) => {
    if (b.completePct !== a.completePct) return b.completePct - a.completePct
    if (b.complete !== a.complete) return b.complete - a.complete
    if (a.incomplete !== b.incomplete) return a.incomplete - b.incomplete
    return a.name.localeCompare(b.name)
  })
}

export function formatPct(value) {
  if (!Number.isFinite(value)) return '0%'
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`
}

export async function loadStandings(classId = '') {
  if (apiEnabled()) {
    if (classId) {
      const standings = await apiGetStandings(classId)
      return {
        classId: standings.classId || classId,
        squadrons: (standings.squadrons || []).map(decorateSquadronStanding),
      }
    }
    const classes = await apiGetStandings()
    return classes.map((item) => ({
      classId: item.classId,
      squadrons: (item.squadrons || []).map(decorateSquadronStanding),
    }))
  }
  return classId ? { classId, squadrons: [] } : []
}
