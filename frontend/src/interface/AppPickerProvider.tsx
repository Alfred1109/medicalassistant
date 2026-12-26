import type { ReactNode } from 'react';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns';
import { zhCN as pickerChinese } from '@mui/x-date-pickers/locales';
import { enUS, zhCN } from 'date-fns/locale';
import { useInterface } from './InterfaceProvider';

// Imported only by pages that use a date picker, never by the application shell.
export function AppPickerProvider({ children }: { children: ReactNode }) {
  const { preferences: { language } } = useInterface();
  return <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={language === 'en-US' ? enUS : zhCN}
    localeText={language === 'zh-CN' ? pickerChinese.components.MuiLocalizationProvider.defaultProps.localeText : undefined}>
    {children}
  </LocalizationProvider>;
}
