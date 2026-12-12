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

import { fields, readAppearance, readPlatform } from './appearance';
import {
  type Appearance, type PlatformPreferences, defaultInterfacePreferences, InterfaceContext,
  type InterfaceContextValue, type InterfacePreferences, type Language,
} from './InterfaceProvider';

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

export default function InterfaceRoot({ children }: { children: ReactNode }) {
  const account = useSelector((state: RootState) => state.auth.user?.id);
  const userRole = useSelector((state: RootState) => state.auth.user?.role);
  const workspace = Boolean(account);
  // Guest choices are shared only with the same-origin OneID page, never imported into another account.
  const [patientPalette, setPatientPaletteState] = useState<PatientPalette>(storedPatientPalette);
  const setPatientPalette = useCallback((palette: PatientPalette) => {
    setPatientPaletteState(palette);
    try { window.localStorage.setItem(PATIENT_PALETTE_KEY, palette); } catch { /* Storage is optional. */ }
  }, []);
  const [languageChoice, setLanguageChoice] = useState(browserLanguage);
  const [refresh, setRefresh] = useState(0);
  const reload = useCallback(() => setRefresh(n => n + 1), []);
  const [state, setState] = useState<{ identity: string; appearance?: Appearance; failed?: boolean }>({ identity: '' });
  const [savingFor, setSavingFor] = useState<string>();
  const session = useRef<AbortController | null>(null);
  const pending = useRef<AbortController | null>(null);
  const identity = JSON.stringify([account, userRole, refresh]);

  useEffect(() => {
    const request = new AbortController();
    session.current = request;
    if (account) {
      httpClient.get('/settings/me', { signal: request.signal }).then(({ data }) => {
        if (!request.signal.aborted) setState({ identity, appearance: readAppearance(data) });
      }).catch(() => {
        if (!request.signal.aborted) setState({ identity, failed: true });
      });
    } else {
      setState({ identity });
      setPatientPaletteState(storedPatientPalette());
      setLanguageChoice(browserLanguage());
    }
    return () => request.abort();
  }, [account, identity]);

  const appearance = state.identity === identity ? state.appearance : undefined;
  const loadFailed = state.identity === identity && !!state.failed;
  const preferences = useMemo<InterfacePreferences>(() => {
    if (appearance) return { ...appearance.defaults, ...appearance.overrides };
    if (!account) return { ...defaultInterfacePreferences, language: languageChoice, palette: patientPalette };
    // While loading or offline, fall back to local display choices without persisting them.
    return { ...defaultInterfacePreferences, language: languageChoice, palette: userRole === 'patient' ? patientPalette : 'professional' };
  }, [account, appearance, userRole, languageChoice, patientPalette]);
  const ready = !account || !!appearance;
  const saving = savingFor === identity;
  const persist = useCallback(async (scope: 'account' | 'platform', changes: Partial<PlatformPreferences>,
    inherit: (keyof InterfacePreferences)[] = []) => {
    const request = session.current;
    if (!ready || !request || request.signal.aborted || pending.current === request) throw new Error('Not ready');
    if (!account) {
      if (scope !== 'account' || !changes.language) throw new Error('Not signed in');
      setLanguageChoice(changes.language);
      try { window.localStorage.setItem(LANGUAGE_STORAGE_KEY, changes.language); } catch { /* Optional. */ }
      return;
    }
    if (!appearance) throw new Error('No settings');
    pending.current = request;
    setSavingFor(identity);
    try {
      const platform = scope === 'platform';
      const { data } = await httpClient.put(platform ? '/admin/settings/appearance' : '/settings/me',
        platform ? { ui: changes, revision: appearance.platformRevision }
          : { ui: changes, ui_revision: appearance.revision, inherit }, { signal: request.signal });
      if (request.signal.aborted) return;
      const next = platform ? { ...appearance, ...readPlatform(data) } : readAppearance(data);
      const saved = platform ? next.platform : next.overrides;
      if ((platform ? next.platformRevision !== appearance.platformRevision + 1 : next.revision !== appearance.revision + 1)
        || fields.some(key => changes[key] !== undefined && changes[key] !== saved[key])
        || inherit.some(key => saved[key] !== undefined)) throw new Error('Unexpected appearance receipt');
      setState({ identity, appearance: next });
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setSavingFor(undefined);
      }
    }
  }, [account, identity, ready, appearance]);

  const { language, theme: mode, reading, compactMode, enableAnimations } = preferences;
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)');
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const dark = mode === 'dark' || (mode === 'auto' && systemDark);
  const animate = enableAnimations && !reducedMotion;
  const theme = useMemo(() => createMedicalTheme({
    dark, compactMode, animate, language, workspace, reading, patient: userRole === 'patient',
    patientPalette: workspace ? preferences.palette : patientPalette,
  }), [dark, compactMode, animate, language, workspace, preferences.palette, patientPalette, reading, userRole]);
  const value = useMemo<InterfaceContextValue>(() => ({
    preferences, patientPalette, setPatientPalette, ready, saving, loadFailed, appearance, reload,
    save: (changes, inherit) => persist('account', changes, inherit),
    savePlatform: changes => persist('platform', changes),
    text: (zh, en) => language === 'en-US' ? en : zh,
    label: zh => language === 'en-US' && Object.prototype.hasOwnProperty.call(englishLabels, zh) ? englishLabels[zh] : zh,
  }), [preferences, patientPalette, setPatientPalette, ready, saving, loadFailed, appearance, reload, persist, language]);

  useEffect(() => {
    document.documentElement.dataset.reading = reading;
    document.documentElement.dataset.palette = preferences.palette;
    document.documentElement.lang = language;
    document.title = language === 'en-US' ? 'RehabAssist' : '医疗康复智能助手';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.dataset.motion = animate ? 'enabled' : 'disabled';
  }, [language, dark, animate, preferences.palette, reading]);

  return <InterfaceContext.Provider value={value}>
    <ThemeProvider theme={theme}>
      <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={language === 'en-US' ? enUS : zhCN}
        localeText={language === 'zh-CN' ? pickerChinese.components.MuiLocalizationProvider.defaultProps.localeText : undefined}>
        {children}
      </LocalizationProvider>
    </ThemeProvider>
  </InterfaceContext.Provider>;
}
