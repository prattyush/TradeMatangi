import type { ReviewMatch, Theme } from './types'

interface Props {
  themes: readonly Theme[]
  selected: ReadonlySet<string>
  match: ReviewMatch
  onToggle(id: string): void
  onMatch(match: ReviewMatch): void
}

/** The theme choice of the Review screen: every theme as a toggle chip (with how many days and trades carry it) and the Any / All switch. */
export default function ThemeFilter({ themes, selected, match, onToggle, onMatch }: Props) {
  return (
    <div className="rv-filter" role="group" aria-label="Themes">
      <div className="rv-filter-chips">
        {themes.map(theme => (
          <button key={theme.theme_id} type="button" className={`rv-chip rv-toggle${theme.system ? ' rv-chip-system' : ''}${theme.status === 'archived' ? ' rv-archived' : ''}`}
            aria-pressed={selected.has(theme.theme_id)} data-theme-id={theme.theme_id} title={theme.description || (theme.status === 'archived' ? 'Archived: it still finds what it was put on' : undefined)}
            onClick={() => onToggle(theme.theme_id)}>
            {theme.name}<small>{theme.days + theme.trades}</small>
          </button>
        ))}
        {themes.length === 0 && <span className="sm-muted">No themes yet. Add one to a day or a trade in Analysis.</span>}
      </div>
      <div className="rv-match" role="group" aria-label="Match">
        <button type="button" aria-pressed={match === 'any'} title="A day or trade with at least one chosen theme" onClick={() => onMatch('any')}>Any</button>
        <button type="button" aria-pressed={match === 'all'} title="Only a day or trade with every chosen theme (a trade also has its day's themes)" onClick={() => onMatch('all')}>All</button>
      </div>
    </div>
  )
}
