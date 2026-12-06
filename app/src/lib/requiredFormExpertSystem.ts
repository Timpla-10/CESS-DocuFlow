/**
 * Rule-Based Expert System for Required Form Classification & Formal Renaming.
 *
 * Inference pipeline (3-tier deterministic rule evaluation):
 *  Tier 1 — Context-Scoped MOO Rules (prioritizes forms belonging to the matched CESS MOO 2025 document)
 *  Tier 2 — Global Canonical University/CSC Form Rules (with phrase scoring, acronyms & exclusion guards)
 *  Tier 3 — Smart Filename Formalizer (safe Title-Case fallback with noise stripping & review flag)
 */

import {
  CANONICAL_FORM_RULES,
  MOO_DOCUMENT_SERVICES,
  type MooDocumentService,
  type MooFormRule,
} from '../data/mooRequiredFormsCatalog'

export type InferenceConfidence = 'high' | 'medium' | 'unmatched'

export interface FormClassificationResult {
  /** Formally formatted required form name. */
  suggestedName: string
  /** Official "Where to Secure" value from CESS MOO 2025 (empty if unmatched). */
  suggestedWhereToGet: string
  /** Rule confidence level for UI badges and review filtering. */
  confidence: InferenceConfidence
  /** Human-readable explanation of which rule fired (expert system explainability). */
  reason: string
  /** Matched MOO rule id (used for checklist merging and completeness tracking). */
  matchedRuleId?: string
  /** Whether the match came from the active document's MOO checklist vs global dictionary. */
  matchedScope: 'document-moo' | 'global-moo' | 'filename-fallback'
  /** Numeric inference score (0–100+). */
  score: number
}

const GENERIC_TOKENS = new Set([
  'form',
  'forms',
  'copy',
  'copies',
  'document',
  'documents',
  'doc',
  'docs',
  'file',
  'files',
  'sheet',
  'letter',
  'certificate',
  'certificates',
  'cert',
  'record',
  'records',
  'report',
  'reports',
  'request',
  'application',
  'supporting',
  'other',
  'others',
  'duly',
  'accomplished',
  'updated',
  'approved',
  'certified',
  'true',
  'of',
  'the',
  'and',
  'for',
  'to',
  'in',
  'on',
  'with',
  'by',
  'from',
  'or',
  'a',
  'an',
  'if',
  'as',
])

/** 2-letter acronyms that are also common English words — require tighter matching. */
const AMBIGUOUS_SHORT_ACRONYMS = new Set(['to', 'or', 'of', 'in', 'id', 'da', 'cf', 'bf', 'bs'])

/** Acronyms preserved in UPPERCASE when formalizing unknown filenames. */
const PRESERVE_UPPERCASE = new Set([
  'MSUN',
  'MSU',
  'CESS',
  'IDS',
  'DSEE',
  'DSSH',
  'CHED',
  'CSC',
  'PRC',
  'PSA',
  'NBI',
  'TOR',
  'PDS',
  'WES',
  'COR',
  'COE',
  'LOA',
  'INC',
  'IPCR',
  'OPCR',
  'DTR',
  'FSR',
  'FWL',
  'FTL',
  'MOA',
  'MOU',
  'OJT',
  'LET',
  'OSA',
  'HRMO',
  'HR',
  'OVCAA',
  'VCAF',
  'OVCSAS',
  'OC',
  'ID',
  'CV',
  'GWA',
  'TOS',
  'DAD',
  'AAR',
  'CFF',
  'DA',
  'AVR',
  'OR',
  'TO',
  'PPMP',
  'POE',
  'CAPP',
])

const TITLE_LOWERCASE_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'of', 'on', 'or', 'the', 'to', 'with'])

const FILENAME_NOISE_TOKENS = new Set([
  'final',
  'finals',
  'copy',
  'signed',
  'unsigned',
  'scan',
  'scanned',
  'template',
  'blank',
  'editable',
  'fillable',
  'revised',
  'rev',
  'new',
  'latest',
  'updated',
  'official',
  'msun',
  'cess',
  'ids',
  'ohrm',
  'oqams',
  'pdf',
  'doc',
  'docx',
])

/** Strip extension and normalize separators/camelCase into clean lowercase words. */
export function normalizeFilenameText(raw: string): string {
  const withoutExt = raw.replace(/\.(pdf|docx?|rtf|odt)$/i, '')
  const splitCamel = withoutExt
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-zA-Z])/g, '$1 $2')
  return splitCamel
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeLabel(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function hasWholePhrase(haystack: string, phrase: string): boolean {
  const normalizedPhrase = normalizeLabel(phrase)
  if (!normalizedPhrase) return false
  const re = new RegExp(`(?:^|\\s)${escapeRegExp(normalizedPhrase)}(?:$|\\s)`)
  return re.test(haystack)
}

/**
 * Matches the Secretary's typed Document Title (and selected audience) against
 * the 33 official CESS Manual of Operations (2025) service entries.
 */
export function matchMooDocumentService(
  documentTitle: string,
  audience?: 'student' | 'faculty',
): { service: MooDocumentService; score: number } | null {
  const normalizedTitle = normalizeLabel(documentTitle)
  if (!normalizedTitle || normalizedTitle.length < 2) return null

  const titleTokens = normalizedTitle.split(' ').filter((t) => t.length >= 2 && !GENERIC_TOKENS.has(t))
  let best: { service: MooDocumentService; score: number } | null = null

  for (const service of MOO_DOCUMENT_SERVICES) {
    let score = 0
    const serviceNorm = normalizeLabel(service.title)

    if (normalizedTitle === serviceNorm) {
      score = 120
    } else {
      // Check aliases first (exact or phrase containment)
      for (const alias of service.aliases) {
        const aliasNorm = normalizeLabel(alias)
        if (!aliasNorm) continue
        if (normalizedTitle === aliasNorm) {
          score = Math.max(score, 105)
        } else if (hasWholePhrase(normalizedTitle, aliasNorm)) {
          const words = aliasNorm.split(' ').length
          score = Math.max(score, words >= 2 ? 78 : aliasNorm.length >= 4 ? 58 : 48)
        } else if (aliasNorm.length >= 4 && hasWholePhrase(aliasNorm, normalizedTitle)) {
          score = Math.max(score, 62)
        }
      }

      // Check direct title token overlap
      if (titleTokens.length > 0) {
        const serviceTokens = new Set(serviceNorm.split(' ').filter((t) => t.length >= 2 && !GENERIC_TOKENS.has(t)))
        let overlap = 0
        for (const tok of titleTokens) {
          if (serviceTokens.has(tok)) overlap += 1
        }
        if (overlap > 0) {
          const ratio = overlap / Math.max(titleTokens.length, 1)
          score = Math.max(score, Math.round(35 + ratio * 45))
        }
      }
    }

    if (score === 0) continue

    // Audience alignment tie-breaker (e.g., "Leave" -> Student LOA vs Faculty Leave Form)
    if (audience) {
      if (service.audience === audience) {
        score += 14
      } else {
        score -= 16
      }
    }

    if (score >= 38 && (!best || score > best.score)) {
      best = { service, score }
    }
  }

  return best
}

interface RuleEvaluation {
  rule: MooFormRule
  score: number
  matchedSignals: string[]
  scope: 'document-moo' | 'global-moo'
}

function evaluateFormRule(
  rule: MooFormRule,
  normalizedFile: string,
  fileTokens: string[],
  rawTokenCount: number,
  scope: 'document-moo' | 'global-moo',
): RuleEvaluation | null {
  const tokenSet = new Set(fileTokens)

  // 1. Negative exclusion guards — prevents false positives like "medical-certificate" -> "Certificate of Registration"
  if (rule.excludeTerms?.length) {
    for (const excluded of rule.excludeTerms) {
      if (hasWholePhrase(normalizedFile, excluded)) {
        return null
      }
    }
  }

  let score = 0
  const matchedSignals: string[] = []

  // 2. Multi-word / exact phrase rules (highest precision)
  let bestPhraseScore = 0
  let bestPhrase = ''
  if (rule.phrases?.length) {
    for (const phrase of rule.phrases) {
      if (hasWholePhrase(normalizedFile, phrase)) {
        const wordCount = normalizeLabel(phrase).split(' ').length
        const candidateScore = wordCount >= 3 ? 72 : wordCount === 2 ? 62 : 46
        if (candidateScore > bestPhraseScore) {
          bestPhraseScore = candidateScore
          bestPhrase = phrase
        }
      }
    }
  }
  if (bestPhraseScore > 0) {
    score += bestPhraseScore
    matchedSignals.push(`phrase "${bestPhrase}"`)
  }

  // 3. Exact acronym / form code rules
  if (rule.acronyms?.length) {
    let bestAcronymScore = 0
    let bestAcronym = ''
    for (const rawAcronym of rule.acronyms) {
      const ac = rawAcronym.toLowerCase()
      if (!tokenSet.has(ac)) continue

      // Guard against ambiguous 2-letter English prepositions ("to", "or") inside longer sentences
      if (AMBIGUOUS_SHORT_ACRONYMS.has(ac)) {
        // Only treat as an acronym if filename is very short (e.g. "TO_2025.pdf", "OR_123.pdf")
        // or the acronym appears at the very start of the filename
        const nonNumericTokens = fileTokens.filter((t) => !/^\d+$/.test(t) && !FILENAME_NOISE_TOKENS.has(t))
        const isStandaloneOrLeading = nonNumericTokens.length <= 2 || fileTokens[0] === ac
        if (!isStandaloneOrLeading) continue
        if (44 > bestAcronymScore) {
          bestAcronymScore = 44
          bestAcronym = ac.toUpperCase()
        }
      } else if (ac.length >= 3) {
        if (56 > bestAcronymScore) {
          bestAcronymScore = 56
          bestAcronym = ac.toUpperCase()
        }
      } else if (48 > bestAcronymScore) {
        bestAcronymScore = 48
        bestAcronym = ac.toUpperCase()
      }
    }
    if (bestAcronymScore > 0) {
      score += bestAcronymScore
      matchedSignals.push(`code "${bestAcronym}"`)
    }
  }

  // 4. Supporting keyword rules
  if (rule.keywords?.length) {
    let strongHits = 0
    let genericHits = 0
    const hitWords: string[] = []
    for (const rawKw of rule.keywords) {
      const kw = normalizeLabel(rawKw)
      if (!kw) continue
      const matched = kw.includes(' ')
        ? hasWholePhrase(normalizedFile, kw)
        : tokenSet.has(kw) || (kw.length >= 5 && fileTokens.some((t) => t.startsWith(kw) || kw.startsWith(t) && t.length >= 5))
      if (!matched) continue
      if (GENERIC_TOKENS.has(kw)) {
        genericHits += 1
      } else {
        strongHits += 1
        hitWords.push(kw)
      }
    }

    if (strongHits > 0) {
      score += Math.min(strongHits * 22, 54) + Math.min(genericHits * 6, 12)
      matchedSignals.push(`keywords (${hitWords.slice(0, 3).join(', ')})`)
    }
  }

  if (score === 0) return null

  // 5. Context priority boost when the rule belongs to the active MOO document
  if (scope === 'document-moo' && score >= 22) {
    score += 18
  }

  // Slight bonus when the filename is concise and mostly explained by this rule
  if (rawTokenCount <= 4 && score >= 44) {
    score += 4
  }

  return { rule, score, matchedSignals, scope }
}

/**
 * Tier 3 safe fallback: converts a raw nuanced filename like
 * "ched-memo-scholarship-2025_v2 (1).pdf" into clean formal Title Case
 * ("CHED Memo Scholarship").
 */
export function formalizeFilename(fileName: string): string {
  const withoutExt = fileName.replace(/\.(pdf|docx?|rtf|odt)$/i, '')
  const splitCamel = withoutExt
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')

  const rawParts = splitCamel
    .replace(/[_./\\()[\]]+/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)

  const cleaned: string[] = []
  for (let i = 0; i < rawParts.length; i += 1) {
    const part = rawParts[i]
    const lower = part.toLowerCase()
    const prevLower = cleaned[cleaned.length - 1]?.toLowerCase()

    // Strip standalone version markers like v1, v2, rev00, rev02
    if (/^(v|ver|rev)\d+$/i.test(part)) continue
    // Strip 4-digit calendar years (1990–2039) and 6-8 digit date stamps
    if (/^(19|20)\d{2}$/.test(part) || /^\d{6,8}$/.test(part)) continue
    // Strip standalone small copy numbers (e.g. "(1)", "(2)") unless preceded by "form" (e.g., "Form 6", "Form 212")
    if (/^\d{1,3}$/.test(part) && prevLower !== 'form' && prevLower !== 'no') continue
    // Strip trailing file noise tags (final, copy, scan, etc.)
    if (FILENAME_NOISE_TOKENS.has(lower)) continue

    cleaned.push(part)
  }

  const finalParts = cleaned.length > 0 ? cleaned : rawParts
  if (finalParts.length === 0) return 'Untitled Required Form'

  return finalParts
    .map((word, idx) => {
      const upper = word.toUpperCase()
      if (PRESERVE_UPPERCASE.has(upper)) return upper
      const lower = word.toLowerCase()
      if (idx > 0 && TITLE_LOWERCASE_WORDS.has(lower)) return lower
      return lower.charAt(0).toUpperCase() + lower.slice(1)
    })
    .join(' ')
}

/**
 * Classifies a single attached file against the CESS MOO 2025 expert system.
 */
export function classifyRequiredFormFile(
  fileName: string,
  contextService?: MooDocumentService | null,
): FormClassificationResult {
  const normalizedFile = normalizeFilenameText(fileName)
  const fileTokens = normalizedFile ? normalizedFile.split(' ').filter(Boolean) : []

  const candidates: RuleEvaluation[] = []

  // Tier 1: Rules scoped to the matched/selected CESS MOO document
  if (contextService) {
    for (const rule of contextService.requiredForms) {
      const evaluated = evaluateFormRule(rule, normalizedFile, fileTokens, fileTokens.length, 'document-moo')
      if (evaluated) candidates.push(evaluated)
    }
  }

  // Tier 2: Global canonical university & CSC form dictionary
  for (const rule of CANONICAL_FORM_RULES) {
    const evaluated = evaluateFormRule(rule, normalizedFile, fileTokens, fileTokens.length, 'global-moo')
    if (evaluated) candidates.push(evaluated)
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    // Tie-break in favor of the active document's own MOO checklist
    if (a.scope !== b.scope) return a.scope === 'document-moo' ? -1 : 1
    return 0
  })

  const best = candidates[0]

  if (best && best.score >= 38) {
    const confidence: InferenceConfidence = best.score >= 56 ? 'high' : 'medium'
    const scopeLabel =
      best.scope === 'document-moo' && contextService
        ? `${contextService.title} (MOO p. ${contextService.mooPage})`
        : 'CESS MOO 2025 Standard Form'
    return {
      suggestedName: best.rule.name,
      suggestedWhereToGet: best.rule.whereToSecure,
      confidence,
      reason: `Matched ${scopeLabel} via ${best.matchedSignals.join(' + ')}`,
      matchedRuleId: best.rule.id,
      matchedScope: best.scope,
      score: best.score,
    }
  }

  // Tier 3: Safe fallback — formal Title Case cleanup without guessing an unrelated MOO form
  return {
    suggestedName: formalizeFilename(fileName),
    suggestedWhereToGet: '',
    confidence: 'unmatched',
    reason: 'No MOO rule matched — auto-formatted from filename (review recommended)',
    matchedScope: 'filename-fallback',
    score: best?.score ?? 0,
  }
}

/**
 * Checks whether a specific CESS MOO required form is already represented in
 * the secretary's current draft list (and whether it has a file attached).
 */
export function getMooRequirementCoverage(
  mooRule: MooFormRule,
  drafts: { name: string; file?: File; matchedRuleId?: string }[],
): 'attached' | 'listed' | 'missing' {
  const normRuleName = normalizeLabel(mooRule.name)
  const ruleKeywords = new Set(
    normRuleName.split(' ').filter((t) => t.length >= 3 && !GENERIC_TOKENS.has(t)),
  )

  let foundListed = false
  for (const draft of drafts) {
    const matchesById = draft.matchedRuleId && draft.matchedRuleId === mooRule.id
    const normDraft = normalizeLabel(draft.name)
    const matchesByExactName = normDraft === normRuleName

    let matchesByTokens = false
    if (!matchesById && !matchesByExactName && ruleKeywords.size > 0 && normDraft) {
      const draftTokens = new Set(normDraft.split(' ').filter((t) => t.length >= 3 && !GENERIC_TOKENS.has(t)))
      let overlap = 0
      for (const tok of ruleKeywords) {
        if (draftTokens.has(tok)) overlap += 1
      }
      const ratio = overlap / ruleKeywords.size
      if (ratio >= 0.65 || (ruleKeywords.size === 1 && overlap === 1)) {
        matchesByTokens = true
      }
    }

    if (matchesById || matchesByExactName || matchesByTokens) {
      if (draft.file) return 'attached'
      foundListed = true
    }
  }

  return foundListed ? 'listed' : 'missing'
}
