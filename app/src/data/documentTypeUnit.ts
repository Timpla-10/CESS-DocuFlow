import type { DocumentType, Origin } from './types'

export function documentTypeUnit(type: DocumentType): Origin | undefined {
  if (type.unit) return type.unit
  // Older secretary-created folders recorded their unit with an empty route on the other side.
  if (!type.id.startsWith('dt-')) return undefined
  if (type.idsRoute?.length === 0 && type.cessRoute?.length) return 'CESS'
  if (type.cessRoute?.length === 0 && type.idsRoute?.length) return 'IDS'
  return undefined
}

export function availableInUnit(type: DocumentType, unit: Origin) {
  const assigned = documentTypeUnit(type)
  return !assigned || assigned === unit
}
