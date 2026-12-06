/** How much of the position a target strategy exits at its trigger (Phase 28 Sprint 16 added 3/4). The backend rounds to whole lots, floor, at least one lot. */
export type TargetSize = 'full' | 'half' | 'three_quarter'

export const TARGET_SIZE_LABEL: Record<TargetSize, string> = { full: 'Full', half: 'Half', three_quarter: '3/4' }

/** The label shown on a line, a menu or a select: unknown or missing is Full (the default). */
export const targetSizeLabel = (size?: string | null): string => TARGET_SIZE_LABEL[(size ?? 'full') as TargetSize] ?? 'Full'
