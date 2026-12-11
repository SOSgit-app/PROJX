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

function decorateStandingsPayload(item, fallbackClassId = '') {
  const all = (item?.views?.all || item?.squadrons || []).map(decorateSquadronStanding)
  return {
    classId: item?.classId || fallbackClassId,
    squadrons: all,
    views: {
      all,
      phase1: (item?.views?.phase1 || []).map(decorateSquadronStanding),
      phase2: (item?.views?.phase2 || []).map(decorateSquadronStanding),
    },
  }
}

export function standingsPhaseLabel(phase) {
  if (phase === 'phase1') return 'Phase I'
  if (phase === 'phase2') return 'Phase II'
  return 'All'
}

export function squadronsForStandingsPhase(standings, phase = 'all') {
  if (phase === 'phase1') return standings?.views?.phase1 || []
  if (phase === 'phase2') return standings?.views?.phase2 || []
  return standings?.views?.all || standings?.squadrons || []
}

export async function loadStandings(classId = '') {
  if (apiEnabled()) {
    if (classId) {
      const standings = await apiGetStandings(classId)
      return decorateStandingsPayload(standings, classId)
    }
    const classes = await apiGetStandings()
    return classes.map((item) => decorateStandingsPayload(item))
  }
  return classId
    ? decorateStandingsPayload({ classId, squadrons: [] }, classId)
    : []
}
