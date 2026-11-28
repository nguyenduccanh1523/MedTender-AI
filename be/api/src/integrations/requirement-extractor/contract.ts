export const EXTRACTION_ENGINE = 'rule-v1'
export const MAX_EXTRACTION_SOURCES = 2_000
export const conditionOperators = ['GTE', 'LTE', 'GT', 'LT', 'EQ', 'RANGE', 'IN', 'CONTAINS', 'TEXT'] as const
export const ruleTypes = ['SINGLE', 'AND', 'OR', 'REVIEW'] as const

export type Condition = {
  attribute: string
  operator: typeof conditionOperators[number]
  expected: string
  unit: string
  qualifiers: string
}

export type RequirementRule = {
  logic: typeof ruleTypes[number]
  conditions: Condition[]
  mandatory: boolean | null
  flags: 'NEEDS_REVIEW'[]
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

function boundedText(value: unknown, min: number, max: number): value is string {
  return typeof value === 'string' && !value.includes('\u0000') &&
    [...value.trim()].length >= min && [...value].length <= max
}

export function readRule(value: unknown): RequirementRule {
  if (!isRecord(value)) throw new Error('INVALID_REQUIREMENT_RULE')
  const { logic, conditions, mandatory, flags } = value
  if (typeof logic !== 'string' || !ruleTypes.includes(logic as RequirementRule['logic']) ||
      (mandatory !== null && typeof mandatory !== 'boolean') ||
      !Array.isArray(conditions) || conditions.length < 1 || conditions.length > 12 ||
      ((logic === 'SINGLE' || logic === 'REVIEW') && conditions.length !== 1) ||
      ((logic === 'AND' || logic === 'OR') && conditions.length < 2) ||
      !Array.isArray(flags) || flags.length > 1 || flags.some(flag => flag !== 'NEEDS_REVIEW')) {
    throw new Error('INVALID_REQUIREMENT_RULE')
  }
  const normalized = conditions.map((condition: unknown): Condition => {
    if (!isRecord(condition)) throw new Error('INVALID_REQUIREMENT_RULE')
    const { attribute, operator, expected, unit, qualifiers } = condition
    if (!boundedText(attribute, 1, 180) || !boundedText(expected, 1, 4000) ||
        !boundedText(unit, 0, 60) || !boundedText(qualifiers, 0, 4000) ||
        typeof operator !== 'string' || !conditionOperators.includes(operator as Condition['operator'])) {
      throw new Error('INVALID_REQUIREMENT_RULE')
    }
    const numeric = /^-?\d+(?:[.,]\d+)*$/
    const range = expected.trim().split('..')
    if (operator === 'RANGE' ? range.length !== 2 || range.some(part => !numeric.test(part)) :
      !['TEXT', 'IN', 'CONTAINS'].includes(operator) && !numeric.test(expected.trim())) throw new Error('INVALID_REQUIREMENT_RULE')
    return { attribute: attribute.trim(), operator: operator as Condition['operator'],
      expected: expected.trim(), unit: unit.trim(), qualifiers: qualifiers.trim() }
  })
  return {
    logic: logic as RequirementRule['logic'], conditions: normalized, mandatory,
    flags: flags.length || logic === 'REVIEW' ? ['NEEDS_REVIEW'] : [],
  }
}
