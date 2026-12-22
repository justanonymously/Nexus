import React from 'react';
import { NexusCoreOrb } from '../NexusCoreOrb';
import type { AssistantState, NexusSettings } from '../../core/types';

export interface CoreComponentProps {
  state: AssistantState;
  density: NexusSettings['coreDensity'];
  orbShape?: NexusSettings['orbShape'];
  speedScale?: number;
  primaryColor?: string;
  amberColor?: string;
  assistantName?: string;
  voiceLevel?: number;
  batteryLevel?: number | null;
  batteryCharging?: boolean | null;
  isOnline?: boolean;
  reducedMotion?: boolean;
  onCycleState: (next: AssistantState) => void;
}

export const DefaultCore: React.FC<CoreComponentProps> = ({
  reducedMotion: _reducedMotion,
  ...orbProps
}) => {
  return <NexusCoreOrb {...orbProps} />;
};
