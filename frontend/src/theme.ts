import { typography as type } from './shared/typography';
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
export function createMedicalTheme({ dark = false, compactMode = false, animate = true, language = 'zh-CN', workspace = false, patient = false, reading = 'system' as keyof typeof type.scales, patientPalette = null as WorkspacePalette | null } = {}) {
  const { sizes, desktop, family: font, weights, leading } = type;
  const rem = (px: number) => px / 16 + 'rem';
  const responsive = (key: keyof typeof desktop) => ({
    fontSize: rem(sizes[key]), '@media (min-width:900px)': { fontSize: rem(desktop[key]) },
  });
  const pageTitle = { ...responsive('page'), fontWeight: weights.strong, lineHeight: leading.heading };
  const paragraph = patient
    ? { ...responsive('reading'), lineHeight: leading.reading }
    : { fontSize: rem(sizes.body), lineHeight: leading.body };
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
      ...(workspace && { divider: tokens.line }),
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
      fontFamily: font,
      allVariants: { letterSpacing:'normal' },
      h1: { fontSize:'2.5rem', fontWeight:weights.strong, lineHeight:1.2 },
      h2: { fontSize:'2rem', fontWeight:weights.strong, lineHeight:1.2 },
      h3: { fontSize:'1.75rem', fontWeight:weights.strong, lineHeight:leading.heading },
      h4: pageTitle,
      h5: { ...responsive('section'), fontWeight:weights.medium, lineHeight:leading.heading },
      h6: { ...responsive('section'), fontWeight:weights.medium, lineHeight:leading.heading },
      subtitle1: { fontSize:rem(sizes.object), fontWeight:weights.medium, lineHeight:1.5 },
      subtitle2: { fontSize:rem(sizes.body), fontWeight:weights.medium, lineHeight:1.5 },
      body1: paragraph,
      body2: { fontSize:rem(patient ? sizes.body : sizes.secondary), lineHeight:leading.body },
      caption: { fontSize:rem(patient ? sizes.secondary : sizes.caption), lineHeight:1.5 },
      button: { ...responsive('action'), fontWeight:weights.medium, lineHeight:leading.action, textTransform:'none' },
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
      MuiSelect: { styleOverrides: { select: {
        '&.MuiSelect-select': { whiteSpace:'normal', overflowWrap:'anywhere', height:'auto' },
      } } },
      MuiInputLabel: {
        styleOverrides: { outlined: {
          '&.MuiInputLabel-shrink': { transform:'translate(14px, -0.65rem) scale(0.875)', maxWidth:'calc(114% - 32px)' },
        } },
      },
      MuiInputBase: { styleOverrides: { root: { fontSize:rem(sizes.body), lineHeight:1.5 } } },
      MuiFormHelperText: { styleOverrides: { root: { fontSize:rem(sizes.caption), lineHeight:1.5 } } },
      MuiTabs: {
        styleOverrides: {
          root: ({ ownerState }) => ownerState.variant === 'fullWidth' ? {
            '& .MuiTabs-flexContainer': { flexWrap:'wrap' },
            '& .MuiTab-root': { flexBasis:'auto', flexShrink:0, minWidth:0, maxWidth:'100%', px:1, overflowWrap:'anywhere' },
            '& .MuiTabs-indicator': { display:'none' },
            '& .Mui-selected': { boxShadow:'inset 0 -2px currentColor', bgcolor:'action.selected' },
          } : {},
        },
      },
      MuiTab: { styleOverrides: { root: { fontSize:rem(sizes.status), fontWeight:weights.medium, lineHeight:1.45 } } },
      MuiAlert: {
        styleOverrides: {
          root: { flexWrap:'wrap', alignItems:'center' },
          message: { flex:'1 1 8rem', overflowWrap:'anywhere' },
          action: { flex:'0 0 auto', maxWidth:'100%', flexWrap:'wrap', py:0 },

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
          sizeSmall: { fontSize:rem(sizes.status), lineHeight:leading.action },
          root: {
            overflowWrap:'anywhere',
            textTransform: 'none',
            borderRadius: workspace ? 10 : isSoftLight ? 12 : 8,
            minHeight: !workspace || isSoftLight ? 44 : 36,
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
            fontSize: rem(sizes.table), lineHeight:1.5, fontVariantNumeric:'tabular-nums',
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
            fontSize:rem(sizes.status), lineHeight:leading.action, height:'auto', minHeight:'1.75em',
            '& .MuiChip-label': { whiteSpace:'normal', overflowWrap:'anywhere', py:'0.15em' },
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
            '--rehab-font': font,
            '--rehab-nav-size': rem(sizes.nav),
            '--rehab-caption': rem(sizes.caption),
            '--rehab-object': rem(sizes.object),
            '--rehab-metric': rem(sizes.metric),
            fontSize: reading === 'system' ? '100%' : 'max(' + type.scales[reading] * 100 + '%, ' + type.scales[reading] * 16 + 'px)',
            scrollPaddingBlock: '5rem',
            '@media (min-width:900px)': { '--rehab-metric': rem(desktop.metric) },
            ...Object.fromEntries(Object.entries(tokens).map(([key, value]) => ['--rehab-' + key, value])),
            '--rehab-nav-surface': family.dark.surface,
            '--rehab-nav-text': family.dark.ink,
            '--rehab-nav-line': family.dark.line,
            '--rehab-nav-bg': family.dark['accent-soft'],
            '--rehab-nav-ink': family.dark.accent,
            colorScheme: dark ? 'dark' : 'light',
          },
          ...(workspace && {
            // Floating labels assume a fixed control height. Give them a separate line at high zoom.
            'main': { containerName: 'workspace', containerType: 'inline-size' },
            '@container workspace (max-width: 18rem)': {
              '.MuiTextField-root > .MuiInputLabel-outlined': {
                position: 'static', transform: 'none', whiteSpace:'normal', maxWidth:'100%',
                fontSize:rem(sizes.secondary), lineHeight:1.5, marginBottom:'0.3em',
              },
              '.MuiTextField-root > .MuiInputLabel-outlined + .MuiOutlinedInput-root legend': { display:'none' },
              '.MuiFormControl-root': { maxWidth:'100%' },
            },
            // The shell owns page gutters; embedded form containers keep their own spacing.
            'main > .MuiContainer-root': { paddingInline: 0, marginBlock: 0 },
            'main .MuiPaper-root:is(.MuiPaper-elevation1, .MuiPaper-elevation2, .MuiPaper-elevation3):not(.MuiAlert-root, .MuiAppBar-root)': {
              boxShadow: 'none', backgroundImage: 'none', border: '1px solid ' + tokens.line,
            },
            'main .MuiPaper-root:not(.MuiPaper-rounded)': { borderRadius: 0 },
            'main :is(button, a, input, textarea, [tabindex]):focus-visible': {
              scrollMarginBlockEnd: 'var(--bottom-bar, 0px)',
            },
            'main h1.MuiTypography-root': { ...pageTitle, overflowWrap:'anywhere', textWrap:'balance' },
            'main h2.MuiTypography-root': { ...responsive('section'), fontWeight:weights.strong, lineHeight:leading.heading },
            'main h3.MuiTypography-root': { fontSize:rem(sizes.object), fontWeight:weights.medium, lineHeight:1.5 },
            'main .MuiTypography-root': { overflowWrap:'anywhere' },
            'main time, main output, .MuiTablePagination-root': { fontVariantNumeric:'tabular-nums' },
          }),
          '.MuiOutlinedInput-root .MuiOutlinedInput-notchedOutline legend': { fontSize:'0.875rem' },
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
