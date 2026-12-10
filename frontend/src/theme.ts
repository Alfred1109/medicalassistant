import { createTheme } from '@mui/material/styles';
import { Theme } from '@mui/material/styles';
import { zhCN } from '@mui/material/locale';

// 声明模块扩展MUI的主题类型
declare module '@mui/material/styles' {
  interface Theme {
    status: {
      danger: string;
    };
    customShadows: {
      card: string;
      dialog: string;
      buttonHover: string;
    };
  }

  interface ThemeOptions {
    status?: {
      danger?: string;
    };
    customShadows?: {
      card?: string;
      dialog?: string;
      buttonHover?: string;
    };
  }

  interface Palette {
    neutral: {
      main: string;
      light: string;
      dark: string;
      contrastText: string;
    };
    medical: {
      main: string;
      light: string;
      dark: string;
      contrastText: string;
    };
  }

  interface PaletteOptions {
    neutral?: {
      main?: string;
      light?: string;
      dark?: string;
      contrastText?: string;
    };
    medical?: {
      main?: string;
      light?: string;
      dark?: string;
      contrastText?: string;
    };
  }
}

export type PatientPalette = 'peach' | 'candy';

// 主题配色方案
// 创建医疗主题配色
export function createMedicalTheme({ dark = false, compactMode = false, animate = true, language = 'zh-CN', workspace = false, patientPalette = null as PatientPalette | null } = {}) {
  const isPatientLight = !dark && (patientPalette === 'peach' || patientPalette === 'candy');
  const isCandy = patientPalette === 'candy';
  const primaryPalette = isPatientLight
    ? (isCandy
      ? { main: '#D84B82', light: '#FFE8F1', dark: '#9E2B5B', contrastText: '#FFFFFF' }
      : { main: '#C85A6A', light: '#FCEBEF', dark: '#9E3B4A', contrastText: '#FFFFFF' })
    : {
        main: workspace ? (dark ? '#BAA6E4' : '#563391') : '#2563EB',
        light: workspace ? '#BAA6E4' : '#60A5FA',
        dark: workspace ? '#492879' : '#1E40AF',
        contrastText: workspace && dark ? '#211532' : '#FFFFFF',
      };
  const secondaryPalette = isPatientLight
    ? (isCandy
      ? { main: '#156E4B', light: '#E2F8EE', dark: '#0E4E35', contrastText: '#FFFFFF' }
      : { main: '#226845', light: '#E7F3EB', dark: '#164E32', contrastText: '#FFFFFF' })
    : {
        main: '#10B981', // 治愈绿色
        light: '#34D399',
        dark: '#059669',
        contrastText: '#FFFFFF',
      };
  const canvasBg = dark ? '#111827' : isPatientLight ? (isCandy ? '#FDF8FF' : '#FCF9F4') : '#F7F6F4';
  const primaryText = dark ? '#F3F4F6' : isPatientLight ? (isCandy ? '#231E2E' : '#24212B') : '#111827';
  const secondaryText = dark ? '#C4CBD6' : isPatientLight ? (isCandy ? '#574F66' : '#575361') : '#6B7280';

  return createTheme({
    spacing: compactMode ? 6 : 8,
    palette: {
      mode: dark ? 'dark' : 'light',
      primary: primaryPalette,
      secondary: secondaryPalette,
      error: {
        main: '#EF4444',
        light: '#F87171',
        dark: '#B91C1C',
        contrastText: '#FFFFFF',
      },
      warning: {
        main: '#F59E0B',
        light: '#FBBF24',
        dark: '#D97706',
        contrastText: '#FFFFFF',
      },
      info: {
        main: '#3B82F6',
        light: '#60A5FA',
        dark: '#2563EB',
        contrastText: '#FFFFFF',
      },
      success: {
        main: '#10B981',
        light: '#34D399',
        dark: '#059669',
        contrastText: '#FFFFFF',
      },
      neutral: {
        main: '#6B7280',
        light: '#9CA3AF',
        dark: '#4B5563',
        contrastText: '#FFFFFF',
      },
      medical: {
        main: '#8B5CF6', // 医疗紫色
        light: '#A78BFA',
        dark: '#7C3AED',
        contrastText: '#FFFFFF',
      },
      background: {
        default: canvasBg,
        paper: dark ? '#1F2937' : '#FFFFFF',
      },
      text: {
        primary: primaryText,
        secondary: secondaryText,
        disabled: dark ? '#8A96A8' : '#9CA3AF',
      },
    },
    typography: {
      fontFamily: '"Inter", "Roboto", "Helvetica", "Arial", sans-serif',
      h1: {
        fontSize: '2.5rem',
        fontWeight: 700,
        lineHeight: 1.2,
      },
      h2: {
        fontSize: '2rem',
        fontWeight: 700,
        lineHeight: 1.2,
      },
      h3: {
        fontSize: '1.75rem',
        fontWeight: 600,
        lineHeight: 1.2,
      },
      h4: {
        fontSize: '1.5rem',
        fontWeight: 600,
        lineHeight: 1.2,
      },
      h5: {
        fontSize: '1.25rem',
        fontWeight: 600,
        lineHeight: 1.2,
      },
      h6: {
        fontSize: '1rem',
        fontWeight: 600,
        lineHeight: 1.2,
      },
      subtitle1: {
        fontSize: '1rem',
        fontWeight: 500,
      },
      subtitle2: {
        fontSize: '0.875rem',
        fontWeight: 500,
      },
      body1: {
        fontSize: isPatientLight ? '1.0625rem' : '1rem',
        lineHeight: 1.55,
      },
      body2: {
        fontSize: isPatientLight ? '0.9375rem' : '0.875rem',
        lineHeight: 1.55,
      },
      button: {
        fontWeight: 600,
        fontSize: isPatientLight ? '0.95rem' : '0.875rem',
        textTransform: 'none',
      },
    },
    shape: {
      borderRadius: isPatientLight ? 14 : 10,
    },
    status: {
      danger: '#FF1943',
    },
    customShadows: {
      card: '0px 2px 8px rgba(0, 0, 0, 0.08)',
      dialog: '0px 8px 24px rgba(0, 0, 0, 0.12)',
      buttonHover: '0px 4px 8px rgba(37, 99, 235, 0.3)',
    },
    components: {
      MuiButton: {
        styleOverrides: {
          root: {
            textTransform: 'none',
            borderRadius: isPatientLight ? 12 : 8,
            minHeight: isPatientLight ? 44 : undefined,
            boxShadow: 'none',
            fontWeight: 600,
            ':hover': {
              boxShadow: '0px 4px 8px rgba(0, 0, 0, 0.1)',
            },
          },
          contained: {
            ':hover': {
              boxShadow: '0px 4px 8px rgba(0, 0, 0, 0.2)',
            },
          },
          containedPrimary: {
            ':hover': {
              boxShadow: '0px 4px 8px rgba(37, 99, 235, 0.3)',
            },
          },
          containedSecondary: {
            ':hover': {
              boxShadow: '0px 4px 8px rgba(16, 185, 129, 0.3)',
            },
          },
        },
      },
      MuiCard: {
        styleOverrides: {
          root: {
            borderRadius: 12,
            boxShadow: '0px 2px 8px rgba(0, 0, 0, 0.08)',
            border: '1px solid rgba(0, 0, 0, 0.05)',
            transition: 'transform 0.3s, box-shadow 0.3s',
            ':hover': {
              boxShadow: '0px 4px 12px rgba(0, 0, 0, 0.12)',
              transform: 'translateY(-2px)',
            },
          },
        },
      },
      MuiPaper: {
        styleOverrides: {
          root: {
            borderRadius: 12,
          },
          elevation1: {
            boxShadow: '0px 2px 8px rgba(0, 0, 0, 0.08)',
          },
          elevation2: {
            boxShadow: '0px 4px 12px rgba(0, 0, 0, 0.12)',
          },
        },
      },
      MuiTablePagination: {
        styleOverrides: {
          toolbar: ({ theme }) => ({
            [theme.breakpoints.down('sm')]: {
              flexWrap: 'wrap',
              columnGap: theme.spacing(1),
              paddingBlock: theme.spacing(0.5),
              minHeight: 'auto',
              '& .MuiTablePagination-spacer': { display: 'none' },
              '& .MuiTablePagination-input': { marginInline: 0 },
              '& .MuiTablePagination-actions': { marginInlineStart: 'auto' },
            },
          }),
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: {
            padding: compactMode ? '8px 12px' : '12px 16px',
            borderBottom: '1px solid rgba(0, 0, 0, 0.05)',
          },
          head: {
            backgroundColor: dark ? '#263448' : '#F9FAFB',
            fontWeight: 600,
            color: dark ? '#F3F4F6' : '#111827',
          },
        },
      },
      MuiChip: {
        styleOverrides: {
          root: {
            borderRadius: 8,
          },
          filled: {
            '&.MuiChip-colorDefault': {
              backgroundColor: dark ? '#384659' : '#F3F4F6',
            },
            '&.MuiChip-colorPrimary': {
              backgroundColor: '#DBEAFE',
              color: '#1E40AF',
            },
            '&.MuiChip-colorSecondary': {
              backgroundColor: '#D1FAE5',
              color: '#065F46',
            },
            '&.MuiChip-colorInfo': {
              backgroundColor: '#DBEAFE',
              color: '#1E40AF',
            },
            '&.MuiChip-colorSuccess': {
              backgroundColor: '#D1FAE5',
              color: '#065F46',
            },
            '&.MuiChip-colorWarning': {
              backgroundColor: '#FEF3C7',
              color: '#92400E',
            },
            '&.MuiChip-colorError': {
              backgroundColor: '#FEE2E2',
              color: '#B91C1C',
            },
          },
        },
      },
      MuiCssBaseline: {
        styleOverrides: {
          body: {
            margin: 0,
            padding: 0,
            scrollBehavior: animate ? 'smooth' : 'auto',
            '&::-webkit-scrollbar': {
              width: '8px',
              height: '8px',
            },
            '&::-webkit-scrollbar-track': {
              background: dark ? '#233044' : '#F1F1F1',
            },
            '&::-webkit-scrollbar-thumb': {
              background: dark ? '#5F6F89' : '#C1C1C1',
              borderRadius: '4px',
            },
            '&::-webkit-scrollbar-thumb:hover': {
              background: '#A8A8A8',
            },
          },
        },
      },
      MuiToolbar: {
        styleOverrides: {
          root: {
            borderBottom: '1px solid rgba(0, 0, 0, 0.05)',
          },
        },
      },
      MuiTextField: {
        styleOverrides: {
          root: {
            '& .MuiOutlinedInput-root': {
              borderRadius: 8,
              '&:hover .MuiOutlinedInput-notchedOutline': {
                borderColor: '#2563EB',
              },
              '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
                borderColor: '#2563EB',
                borderWidth: '1.5px',
              },
            },
          },
        },
      },
      MuiDialogTitle: {
        styleOverrides: {
          root: {
            fontSize: '1.25rem',
            fontWeight: 600,
          },
        },
      },
      MuiUseMediaQuery: {
        defaultProps: {
          noSsr: true,
        },
      },
    },
    transitions: {
      easing: {
        easeInOut: 'cubic-bezier(0.4, 0, 0.2, 1)',
        easeOut: 'cubic-bezier(0.0, 0, 0.2, 1)',
        easeIn: 'cubic-bezier(0.4, 0, 1, 1)',
        sharp: 'cubic-bezier(0.4, 0, 0.6, 1)',
      },
      duration: {
        shortest: animate ? 150 : 0,
        shorter: animate ? 200 : 0,
        short: animate ? 250 : 0,
        standard: animate ? 300 : 0,
        complex: animate ? 375 : 0,
        enteringScreen: animate ? 225 : 0,
        leavingScreen: animate ? 195 : 0,
      },
    },
  }, language === 'zh-CN' ? zhCN : {});
}

const theme = createMedicalTheme();

export default theme;
