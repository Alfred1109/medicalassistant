import type { typography } from '../shared/typography';
import { createContext, useContext } from 'react';
import type { PatientPalette, WorkspacePalette } from '../theme';

export type Language = 'zh-CN' | 'en-US';
export type InterfacePreferences = {
  palette: WorkspacePalette;
  language: Language;
  theme: 'light' | 'dark' | 'auto';
  reading: keyof typeof typography.scales;
  compactMode: boolean;
  enableAnimations: boolean;
};

export const defaultInterfacePreferences: InterfacePreferences = {
  palette: 'professional',
  language: 'zh-CN',
  theme: 'light',
  reading: 'system',
  compactMode: false,
  enableAnimations: true,
};

export type PlatformPreferences = Omit<InterfacePreferences, 'palette'> & { palette: WorkspacePalette | 'role' };
export const factoryDefaults: PlatformPreferences = { ...defaultInterfacePreferences, palette: 'role' };
export type Appearance = {
  platform: PlatformPreferences;
  defaults: InterfacePreferences;
  overrides: Partial<InterfacePreferences>;
  revision: number;
  platformRevision: number;
};

export type InterfaceContextValue = {
  preferences: InterfacePreferences;
  patientPalette: PatientPalette;
  setPatientPalette: (palette: PatientPalette) => void;
  ready: boolean;
  saving: boolean;
  text: (zh: string, en: string) => string;
  label: (zh: string) => string;
  appearance?: Appearance;
  loadFailed: boolean;
  reload: () => void;
  savePlatform: (changes: PlatformPreferences) => Promise<void>;
  save: (changes: Partial<InterfacePreferences>, inherit?: (keyof InterfacePreferences)[]) => Promise<void>;
};

export const InterfaceContext = createContext<InterfaceContextValue>({
  preferences: defaultInterfacePreferences,
  patientPalette: 'peach',
  setPatientPalette: () => {},
  ready: true,
  saving: false,
  loadFailed: false,
  reload: () => {},
  savePlatform: async () => {},
  text: zh => zh,
  label: zh => zh,
  save: async () => {},
});

export function useInterface() {
  return useContext(InterfaceContext);
}
