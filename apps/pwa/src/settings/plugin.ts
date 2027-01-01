import type { Node } from '@kinyo/ui'
import type { AgentProfile, PersonalState } from '../personal'

/**
 * A pluggable settings component. It requests its own API under `/local/v1/plugins/<id>`;
 * Chat core only renders the slot and passes generic props.
 */
export type SettingsPlugin = {
  id: string
  label: string
  /** Top-level settings screen content. */
  screen?: (props: { onChange: (state: PersonalState) => void }) => Node
  /** Section shown inside a saved Being's editor. */
  agent?: (props: { agent: AgentProfile; onChange: (state: PersonalState) => void }) => Node
}
