import { createContext, useContext } from 'react';
import type { PatientPalette } from '../theme';

export type Language = 'zh-CN' | 'en-US';
export type InterfacePreferences = {
  language: Language;
  theme: 'light' | 'dark' | 'auto';
  compactMode: boolean;
  enableAnimations: boolean;
};

export const defaultInterfacePreferences: InterfacePreferences = {
  language: 'zh-CN',
  theme: 'light',
  compactMode: false,
  enableAnimations: true,
};

export type InterfaceContextValue = {
  preferences: InterfacePreferences;
  patientPalette: PatientPalette;
  setPatientPalette: (palette: PatientPalette) => void;
  ready: boolean;
  saving: boolean;
  text: (zh: string, en: string) => string;
  label: (zh: string) => string;
  save: (changes: Partial<InterfacePreferences>) => Promise<void>;
};

export const InterfaceContext = createContext<InterfaceContextValue>({
  preferences: defaultInterfacePreferences,
  patientPalette: 'peach',
  setPatientPalette: () => {},
  ready: true,
  saving: false,
  text: zh => zh,
  label: zh => zh,
  save: async () => {},
});

export function useInterface() {
  return useContext(InterfaceContext);
}
