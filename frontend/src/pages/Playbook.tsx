import Component from '../../../shared/playbook/ui/PlaybookScreen'
import { withWebsiteAnalysis } from '../services/analysisEnvironment'

/** The Playbook on the website and the webapp, on the Analysis environment (its own chart renderer setting and request transport). */
export default withWebsiteAnalysis(Component)
