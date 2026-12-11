import PlaybookScreen from '../../shared/playbook/ui/PlaybookScreen'
import { useDesktopDeepDiveHost } from './tools/deepdive/desktopHost'
import { usePatternsRuntime } from './tools/usePatternsRuntime'

/**
 * The Playbook's body on the Windows app: the shared screen, with the Deep Dive's host (patterns transport, account settings and the KLine
 * chart) for the marked examples. The Walkthrough and What If it steps through use the Analysis environment of the `DesktopAnalysis` around it.
 */
export default function DesktopPlaybook({ baseUrl, token, onUnauthorized, active, onDrill }: {
  baseUrl: string; token: string; onUnauthorized: () => void; active: boolean; onDrill?: (category: string, strategy: string) => void
}) {
  const { client, settings } = usePatternsRuntime(baseUrl, token, onUnauthorized, active)
  const deepDiveHost = useDesktopDeepDiveHost(client, settings)
  return <PlaybookScreen deepDiveHost={deepDiveHost} historicalDays={settings.historicalDays} onDrill={onDrill} />
}
