import Component from '../../../shared/playbook/ui/PlaybookScreen'
import { withWebsiteAnalysis } from '../services/analysisEnvironment'
import { useWebsiteDeepDiveHost } from '../components/deepdive/WebsiteDeepDive'
import { loadHistoricalDays } from '../components/SettingsModal'
import '../components/deepdive/deepDiveWeb.css'

function Playbook({ onClose, onDrill }: { onClose?: () => void; onDrill?: (category: string, strategy: string) => void }) {
  // The strategy page shows the Deep Dive's own read-only view of your marked examples, on the chart renderer Analysis & Patterns uses.
  const deepDiveHost = useWebsiteDeepDiveHost()
  return <Component onClose={onClose} deepDiveHost={deepDiveHost} historicalDays={loadHistoricalDays()} onDrill={onDrill} />
}

/** The Playbook on the website and the webapp, on the Analysis environment (its own chart renderer setting and request transport). */
export default withWebsiteAnalysis(Playbook)
