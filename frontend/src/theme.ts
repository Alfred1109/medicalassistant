import { palettes } from './shared/design';
import { alpha, createTheme } from '@mui/material/styles';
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
export type WorkspacePalette = PatientPalette | 'professional';

// 主题配色方案
// 创建医疗主题配色
export function createMedicalTheme({ dark = false, compactMode = false, animate = true, language = 'zh-CN', workspace = false, patientPalette = null as WorkspacePalette | null } = {}) {
  const isSoftLight = !dark && (patientPalette === 'peach' || patientPalette === 'candy');
  const family = palettes[patientPalette || 'professional'];
  const tokens = family[dark ? 'dark' : 'light'];
  const primaryPalette = {
    main: tokens.accent, light: tokens['accent-soft'], dark: tokens.hover, contrastText: tokens['on-accent'],
  };
  const secondaryPalette = {
    main: tokens.sage, light: tokens['sage-soft'], dark: dark ? '#75C49E' : '#104E34', contrastText: tokens['on-accent'],
  };

  return createTheme({
    spacing: compactMode ? 6 : 8,
    palette: {
      mode: dark ? 'dark' : 'light',
      primary: primaryPalette,
      secondary: secondaryPalette,
      error: {
        main: tokens.danger, light: tokens['danger-soft'], dark: dark ? tokens.danger : '#912534',
        contrastText: tokens['on-accent'],
      },
      warning: {
        main: tokens.butter, light: tokens['butter-soft'], dark: dark ? tokens.butter : '#694200',
        contrastText: tokens['on-accent'],
      },
      info: {
        main: tokens.mist, light: tokens['mist-soft'], dark: dark ? tokens.mist : '#194873',
        contrastText: tokens['on-accent'],
      },
      success: {
        main: tokens.sage, light: tokens['sage-soft'], dark: dark ? tokens.sage : '#104E34',
        contrastText: tokens['on-accent'],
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
        default: tokens.canvas,
        paper: tokens.surface,
      },
      text: {
        primary: tokens.ink,
        secondary: tokens.muted,
        disabled: tokens.disabled,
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
        fontSize: isSoftLight ? '1.0625rem' : '1rem',
        lineHeight: 1.55,
      },
      body2: {
        fontSize: isSoftLight ? '0.9375rem' : '0.875rem',
        lineHeight: 1.55,
      },
      button: {
        fontWeight: 600,
        fontSize: isSoftLight ? '0.95rem' : '0.875rem',
        textTransform: 'none',
      },
    },
    shape: {
      borderRadius: isSoftLight ? 14 : 10,
    },
    status: {
      danger: tokens.danger,
    },
    customShadows: {
      card: '0px 2px 8px rgba(0, 0, 0, 0.08)',
      dialog: '0px 8px 24px rgba(0, 0, 0, 0.12)',
      buttonHover: `0px 4px 8px ${alpha(primaryPalette.main, 0.3)}`,
    },
    components: {
      MuiAlert: {
        styleOverrides: {
          standardError: { color: tokens.danger, backgroundColor: tokens['danger-soft'] },
          standardWarning: { color: tokens.butter, backgroundColor: tokens['butter-soft'] },
          standardSuccess: { color: tokens.sage, backgroundColor: tokens['sage-soft'] },
          standardInfo: { color: tokens.mist, backgroundColor: tokens['mist-soft'] },
        },
      },
      MuiButtonBase: {
        styleOverrides: { root: { '&.Mui-focusVisible': { outline: '2px solid currentColor', outlineOffset: 2 } } },
      },
      MuiButton: {
        styleOverrides: {
          root: {
            textTransform: 'none',
            borderRadius: isSoftLight ? 12 : 8,
            minHeight: !workspace || isSoftLight ? 44 : undefined,
            '@media (pointer: coarse)': { minHeight: 44 },
            '&:active': { boxShadow: 'none', filter: 'brightness(0.93)' },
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
              boxShadow: `0px 4px 8px ${alpha(primaryPalette.main, 0.3)}`,
            },
          },
          containedSecondary: {
            ':hover': {
              boxShadow: '0px 4px 8px ' + alpha(secondaryPalette.main, 0.3),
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
            transition: animate ? 'transform 0.15s, box-shadow 0.15s' : 'none',
            '&[href]:hover, &[role=button]:hover': {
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
              backgroundColor: tokens['accent-soft'],
              color: tokens.accent,
            },
            '&.MuiChip-colorSecondary': {
              backgroundColor: tokens['sage-soft'],
              color: tokens.sage,
            },
            '&.MuiChip-colorInfo': {
              backgroundColor: tokens['mist-soft'],
              color: tokens.mist,
            },
            '&.MuiChip-colorSuccess': {
              backgroundColor: tokens['sage-soft'],
              color: tokens.sage,
            },
            '&.MuiChip-colorWarning': {
              backgroundColor: tokens['butter-soft'],
              color: tokens.butter,
            },
            '&.MuiChip-colorError': {
              backgroundColor: tokens['danger-soft'],
              color: tokens.danger,
            },
          },
        },
      },
      MuiCssBaseline: {
        styleOverrides: {
          ':root': {
            ...Object.fromEntries(Object.entries(tokens).map(([key, value]) => ['--rehab-' + key, value])),
            '--rehab-nav-surface': family.dark.surface,
            '--rehab-nav-text': family.dark.ink,
            '--rehab-nav-line': family.dark.line,
            '--rehab-nav-bg': family.dark['accent-soft'],
            '--rehab-nav-ink': family.dark.accent,
            colorScheme: dark ? 'dark' : 'light',
          },
          'a:focus-visible': { outline: '2px solid currentColor', outlineOffset: 2 },
          '.recharts-cartesian-axis-tick-value': { fill: tokens.muted },
          '.recharts-default-tooltip': { backgroundColor: tokens.surface + ' !important', color: tokens.ink, borderColor: tokens.line + ' !important' },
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
                borderColor: primaryPalette.main,
              },
              '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
                borderColor: primaryPalette.main,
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
