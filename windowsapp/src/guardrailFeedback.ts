export interface GuardrailFeedback { type: 'BLOCK' | 'COOLDOWN' | 'BAN' | 'TIMING' | 'RECTANGLE' | 'AVERAGING' | 'BARLOCK'; reason: string }

export function parseGuardrailError(error: unknown): GuardrailFeedback | null {
  const match = String(error).match(/GUARDRAIL:(BLOCK|COOLDOWN|BAN|TIMING|RECTANGLE|AVERAGING|BARLOCK):([^"\n]*)/)
  return match ? { type: match[1] as GuardrailFeedback['type'], reason: match[2].trim() } : null
}
