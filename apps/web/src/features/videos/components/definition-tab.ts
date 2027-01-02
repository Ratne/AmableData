import type { VideoDefinition } from '@amable/api-types';
import type { VideoProblems } from '../lib/definition';

/** What every tab that edits the settings of a video receives: one draft, saved as a whole. */
export interface DefinitionTabProps {
  readonly definition: VideoDefinition;
  readonly edit: (change: (current: VideoDefinition) => VideoDefinition) => void;
  readonly problems: VideoProblems;
  readonly disabled: boolean;
}
