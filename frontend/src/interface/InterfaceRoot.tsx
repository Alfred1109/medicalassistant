import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMediaQuery } from '@mui/material';
import { ThemeProvider } from '@mui/material/styles';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns';
import { zhCN as pickerChinese } from '@mui/x-date-pickers/locales';
import { enUS, zhCN } from 'date-fns/locale';
import { useSelector } from 'react-redux';
import type { RootState } from '../store';
import httpClient from '../services/httpClient';
import { createMedicalTheme, type PatientPalette } from '../theme';
import { englishLabels } from './labels';

import { defaultInterfacePreferences, InterfaceContext, type InterfaceContextValue, type InterfacePreferences, type Language } from './InterfaceProvider';

const LANGUAGE_STORAGE_KEY = 'rehabman.interface-language';
const PATIENT_PALETTE_KEY = 'rehabman.patient-palette';

function storedPatientPalette(): PatientPalette {
  try {
    return window.localStorage.getItem(PATIENT_PALETTE_KEY) === 'candy' ? 'candy' : 'peach';
  } catch {
    return 'peach';
  }
}

function browserLanguage(): Language {
  try {
    return window.localStorage.getItem(LANGUAGE_STORAGE_KEY) === 'en-US' ? 'en-US' : 'zh-CN';
  } catch {
    return 'zh-CN';
  }
}

function decodePreferences(value: unknown, fallback: InterfacePreferences): InterfacePreferences {
  if (!value || typeof value !== 'object') return fallback;
  const ui = value as Partial<InterfacePreferences>;
  return {
    language: ui.language ? ui.language === 'en-US' ? 'en-US' : 'zh-CN' : fallback.language,
    theme: ui.theme === 'light' || ui.theme === 'dark' || ui.theme === 'auto' ? ui.theme : fallback.theme,
    compactMode: typeof ui.compactMode === 'boolean' ? ui.compactMode : fallback.compactMode,
    enableAnimations: typeof ui.enableAnimations === 'boolean' ? ui.enableAnimations : fallback.enableAnimations,
  };
}

function initialPreferences(): InterfacePreferences {
  return { ...defaultInterfacePreferences, language: browserLanguage() };
}

export default function InterfaceRoot({ children }: { children: ReactNode }) {
  const account = useSelector((state: RootState) => state.auth.user?.id);
  const userRole = useSelector((state: RootState) => state.auth.user?.role);
  const workspace = Boolean(account);
  const [patientPalette, setPatientPaletteState] = useState<PatientPalette>(storedPatientPalette);
  const setPatientPalette = useCallback((palette: PatientPalette) => {
    setPatientPaletteState(palette);
    try { window.localStorage.setItem(PATIENT_PALETTE_KEY, palette); } catch { /* Storage is optional. */ }
  }, []);
  const [state, setState] = useState(() => ({ account, preferences: initialPreferences(), ready: !account }));
  const [savingAccount, setSavingAccount] = useState<string | null>(null);
  const session = useRef<AbortController | null>(null);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => {
    const request = new AbortController();
    session.current = request;
    const preferences = initialPreferences();
    setState({ account, ready: !account, preferences });
    if (account) {
      httpClient.get('/settings/me', { signal: request.signal }).then(({ data }) => {
        if (!request.signal.aborted) {
          setState({ account, ready: true, preferences: decodePreferences(data?.ui, preferences) });
        }
      }).catch(() => {
        if (!request.signal.aborted) setState({ account, ready: true, preferences });
      });
    }
    return () => request.abort();
  }, [account]);

  const preferences = state.account === account ? state.preferences : initialPreferences();
  const ready = state.account === account && state.ready;
  const saving = savingAccount === (account ?? 'guest');
  const save = useCallback(async (changes: Partial<InterfacePreferences>) => {
    const request = session.current;
    if (!ready || !request || request.signal.aborted || pending.current === request) {
      throw new Error('Interface preferences are not ready to save');
    }
    pending.current = request;
    const actor = account ?? 'guest';
    setSavingAccount(actor);
    try {
      const result = account
        ? (await httpClient.put('/settings/me', { ui: changes }, { signal: request.signal })).data?.ui
        : changes;
      if (request.signal.aborted) return;
      if (changes.language) {
        try { window.localStorage.setItem(LANGUAGE_STORAGE_KEY, changes.language); } catch { /* Storage is optional. */ }
      }
      setState(current => current.account === account ? {
        ...current, preferences: decodePreferences(result, { ...current.preferences, ...changes }),
      } : current);
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setSavingAccount(current => current === actor ? null : current);
      }
    }
  }, [account, ready]);

  const { language, theme: mode, compactMode, enableAnimations } = preferences;
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)');
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const dark = mode === 'dark' || (mode === 'auto' && systemDark);
  const animate = enableAnimations && !reducedMotion;
  const theme = useMemo(() => createMedicalTheme({
    dark, compactMode, animate, language, workspace,
    patientPalette: userRole === 'patient' ? patientPalette : null,
  }), [dark, compactMode, animate, language, workspace, userRole, patientPalette]);
  const value = useMemo<InterfaceContextValue>(() => ({
    preferences, patientPalette, setPatientPalette, ready, saving, save,
    text: (zh, en) => language === 'en-US' ? en : zh,
    label: zh => language === 'en-US' && Object.prototype.hasOwnProperty.call(englishLabels, zh) ? englishLabels[zh] : zh,
  }), [preferences, patientPalette, setPatientPalette, ready, saving, save, language]);

  useEffect(() => {
    document.documentElement.lang = language;
    document.title = language === 'en-US' ? 'RehabAssist' : '医疗康复智能助手';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.dataset.motion = animate ? 'enabled' : 'disabled';
  }, [language, dark, animate]);

  return <InterfaceContext.Provider value={value}>
    <ThemeProvider theme={theme}>
      <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={language === 'en-US' ? enUS : zhCN}
        localeText={language === 'zh-CN' ? pickerChinese.components.MuiLocalizationProvider.defaultProps.localeText : undefined}>
        {children}
      </LocalizationProvider>
    </ThemeProvider>
  </InterfaceContext.Provider>;
}
