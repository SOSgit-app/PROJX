/** Squadron definitions for SOS Project X flight letter prefixes. */
export const SQUADRONS = [
  {
    id: 'knights',
    name: 'Knights',
    unit: '30th Student Squadron',
    motto: 'Excalibur',
    prefix: 'A',
    rangeLabel: 'A1–A15',
    logo: 'squadrons/knights.jpg',
    accent: '#c62828',
  },
  {
    id: 'bulls',
    name: 'Bulls',
    unit: '31st Student Squadron',
    motto: 'Vereor Taurus',
    prefix: 'B',
    rangeLabel: 'B16–B30',
    logo: 'squadrons/bulls.jpg',
    accent: '#7b1a1a',
  },
  {
    id: 'centurions',
    name: 'Centurions',
    unit: '32d Student Squadron',
    motto: 'Strength and Honor',
    prefix: 'C',
    rangeLabel: 'C31–C46',
    logo: 'squadrons/centurions.jpg',
    accent: '#1b5e20',
  },
  {
    id: 'tigers',
    name: 'Tigers',
    unit: '33d Student Squadron',
    motto: 'Everyone a Tiger',
    prefix: 'F',
    rangeLabel: 'F60–F75',
    logo: 'squadrons/tigers.jpg',
    accent: '#f9a825',
  },
]

export function squadronForFlightId(flightId) {
  const letter = String(flightId || '').trim().charAt(0).toUpperCase()
  return SQUADRONS.find((s) => s.prefix === letter) || null
}

export function flightsForSquadron(flights, squadronId) {
  const squadron = SQUADRONS.find((s) => s.id === squadronId)
  if (!squadron) return []
  return flights.filter((f) => f.id.toUpperCase().startsWith(squadron.prefix))
}

/** Squadrons present in a Data Entry Matrix, in SOS display order. */
export function squadronsInFlights(flights) {
  const present = new Set()
  for (const flight of flights || []) {
    const squadron = squadronForFlightId(flight?.id)
    if (squadron) present.add(squadron.id)
  }
  return SQUADRONS.filter((s) => present.has(s.id))
}

export function matrixGroupKey(squadrons) {
  const ids = (squadrons || [])
    .map((s) => (typeof s === 'string' ? s : s?.id))
    .filter(Boolean)
  return ids.join('-') || 'all'
}

export function matrixGroupLabel(squadrons) {
  const names = (squadrons || [])
    .map((s) => (typeof s === 'string' ? SQUADRONS.find((sq) => sq.id === s)?.name || s : s?.name))
    .filter(Boolean)
  if (names.length === 0) return 'Unknown squadrons'
  if (names.length === 1) return names[0]
  if (names.length === 2) return `${names[0]} & ${names[1]}`
  return `${names.slice(0, -1).join(', ')}, & ${names[names.length - 1]}`
}
