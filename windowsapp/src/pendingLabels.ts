interface LabelPair { expected_category?: string; expected_strategy?: string; actual_category?: string; actual_strategy?: string }

/**
 * A closed trade stays in "Pending exit" until BOTH its Actual and its Expected strategy are entered. An Actual alone (saved on a
 * trade that was never labelled while it ran) does not clear it, nor does an Expected alone.
 */
export function needsExitLabel(label: LabelPair | undefined): boolean {
  const hasActual = Boolean(label?.actual_category || label?.actual_strategy)
  const hasExpected = Boolean(label?.expected_category || label?.expected_strategy)
  return !(hasActual && hasExpected)
}
