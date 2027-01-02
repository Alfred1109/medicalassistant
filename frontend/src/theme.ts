import { typography as type } from './shared/typography';
import { palettes, radii } from './shared/design';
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
  // Material Design 3 uses tonal surface contrast + ultra-soft ambient lift instead of wireframe strokes.
  const surfaceShadow = dark
    ? '0 1px 2px ' + alpha('#000000', .36)
    : '0 1px 2px ' + alpha(tokens.ink, .04) + ', 0 4px 12px ' + alpha(tokens.ink, .035);
  const elevatedShadow = dark
    ? '0 2px 6px ' + alpha('#000000', .45)
    : '0 2px 6px ' + alpha(tokens.ink, .05) + ', 0 8px 24px ' + alpha(tokens.ink, .055);
  const navSurface = tokens.nav;
  const primaryPalette = {
    main: tokens.accent, light: tokens['accent-soft'], dark: tokens.hover, contrastText: tokens['on-accent'],
  };
  const secondaryPalette = {
    main: tokens.sage, light: tokens['sage-soft'], dark: dark ? '#75C49E' : '#104E34', contrastText: tokens['on-accent'],
  };

  return createTheme({
    spacing: compactMode ? 6 : 8,
    palette: {
      divider: tokens.line,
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
      borderRadius: radii.control,
    },
    status: {
      danger: tokens.danger,
    },
    customShadows: {
      card: surfaceShadow,
      dialog: elevatedShadow,
      buttonHover: '0 2px 8px ' + alpha(primaryPalette.main, .22),
    },
    components: {
      // Margins on siblings indent the first item after a wrap and leave no row gap.
      MuiStack: { defaultProps: { useFlexGap: true } },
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
        defaultProps: { allowScrollButtonsMobile: workspace },
        styleOverrides: {
          root: ({ ownerState }) => ownerState.variant === 'fullWidth' ? {
            '& .MuiTabs-flexContainer': { flexWrap:'wrap' },
            '& .MuiTab-root': { flexBasis:'auto', flexShrink:0, minWidth:0, maxWidth:'100%', px:1, overflowWrap:'anywhere' },
            '& .MuiTabs-indicator': { display:'none' },
            '& .Mui-selected': { boxShadow:'inset 0 -2px currentColor', backgroundColor:tokens['accent-soft'] },
          } : {},
        },
      },
      MuiTab: { styleOverrides: { root: {
        fontSize:rem(sizes.status), fontWeight:weights.medium, lineHeight:1.45, textTransform:'none',
        '&.Mui-focusVisible': {outlineOffset:-3},
      } } },
      MuiAlert: {
        styleOverrides: {
          root: { flexWrap:'wrap', alignItems:'flex-start', columnGap:'min(0.7em, 10px)', borderRadius:radii.panel },
          // Give the icon the same first line box as the message, even with larger text.
          icon: {
            marginRight:0, paddingBlock:8, fontSize:'inherit', alignItems:'center',
            '& > svg': { fontSize:'inherit', width:'min(1.4em, 24px)', height:'1lh' },
          },
          message: { flex:'1 1 min(7em, calc(100% - 2.2em))', minWidth:0, paddingBlock:8, overflowWrap:'anywhere' },
          action: { alignSelf:'center', flex:'0 0 auto', maxWidth:'100%', flexWrap:'wrap', padding:0, marginRight:0, gap:8 },

          standardError: { color: tokens.danger, backgroundColor: tokens['danger-soft'] },
          standardWarning: { color: tokens.butter, backgroundColor: tokens['butter-soft'] },
          standardSuccess: { color: tokens.sage, backgroundColor: tokens['sage-soft'] },
          standardInfo: { color: tokens.mist, backgroundColor: tokens['mist-soft'] },
        },
      },
      MuiButtonBase: {
        defaultProps: { disableRipple: true },
        styleOverrides: { root: { '&.Mui-focusVisible': { outline: '2px solid currentColor', outlineOffset: 2 } } },
      },
      // A standalone action must be recognisable before hover. Reserve text for
      // explicit navigation/inline links; filled emphasis belongs to the task.
      MuiButton: {
        defaultProps: { variant: 'outlined' },
        styleOverrides: {
          sizeSmall: { fontSize:rem(sizes.status), lineHeight:leading.action },
          startIcon: { marginLeft: 0, marginRight: '0.45em' },
          endIcon: { marginRight: 0, marginLeft: '0.45em' },
          root: {
            maxWidth: '100%', minWidth: 'min(4rem, 100%)', textAlign: 'center',
            whiteSpace: 'normal', overflowWrap:'anywhere', textWrap:'balance',
            '&.Mui-disabled': { color: tokens.disabled, backgroundColor: tokens['disabled-bg'], borderColor: tokens.line },
            '&:focus-visible': { outline: '2px solid ' + tokens.accent, outlineOffset: 3 },
            textTransform: 'none',
            borderRadius: radii.pill,
            minHeight: !workspace || isSoftLight ? 44 : 40,
            '@media (pointer: coarse)': { minHeight: 44 },
            transition: animate ? 'background-color 180ms, box-shadow 180ms, filter 120ms, transform 180ms cubic-bezier(.2, 0, 0, 1)' : 'none',
            '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
            '&:active': { boxShadow: 'none', filter: 'brightness(0.94)' },
            ...(animate && { '@media (prefers-reduced-motion: no-preference)': {
              '&:active:not([data-navigation])': { transform: 'scale(.97)' },
            } }),
            boxShadow: 'none',
            fontWeight: 600,
            ':hover': { boxShadow: 'none' },
          },
          text: {
            '&:hover:not(.Mui-disabled):not([data-navigation]), &:focus-visible': { textDecoration: 'underline', textUnderlineOffset: '0.24em' },
          },
          outlined: {
            paddingInline: '1em',
            '&.MuiButton-sizeSmall': { paddingInline: '0.75em' },
            '&.MuiButton-colorInherit': { borderColor:'currentColor' },
          },
          contained: {
            fontWeight: weights.medium, paddingInline: '1.35em',
            borderRadius: radii.pill,
            ':hover': { boxShadow: '0 2px 8px ' + alpha(primaryPalette.main, .22) },
          },
          outlinedPrimary: {
            backgroundColor: alpha(tokens.accent, dark ? .10 : .04),
            borderColor: alpha(tokens.accent, dark ? .36 : .24),
            ':hover': { backgroundColor: tokens['accent-soft'] },
          },
        },
      },
      MuiCard: {
        styleOverrides: {
          root: {
            transition: animate ? 'box-shadow 0.15s' : 'none',
            '&[href]:hover, &[role=button]:hover': {
              boxShadow: dark ? 'inset 0 0 0 1px ' + tokens.accent : '0 4px 16px ' + alpha(tokens.ink, .10),
            },
          },
        },
      },
      MuiPaper: {
        styleOverrides: {
          rounded: { borderRadius: radii.panel },
          elevation1: { backgroundColor: tokens['surface-lowest'], boxShadow: surfaceShadow, backgroundImage: 'none' },
          elevation2: { backgroundColor: tokens['surface-container'], boxShadow: surfaceShadow, backgroundImage: 'none' },
          elevation3: { backgroundColor: tokens['surface-high'], boxShadow: elevatedShadow, backgroundImage: 'none' },
          outlined: { borderColor: tokens.line, backgroundColor: tokens['surface-lowest'] },
        },
      },
      MuiDialog: {
        styleOverrides: {
          paper: ({ ownerState }) => ownerState.fullScreen ? {} : {
            borderRadius: radii.dialog,
            backgroundColor: tokens['surface-high'],
            boxShadow: elevatedShadow,
            '@media (max-width: 599.95px)': {
              margin: 12,
              width: 'calc(100% - 24px)',
              maxWidth: 'calc(100% - 24px)',
              maxHeight: 'calc(100dvh - 24px)',
            },
          },
        },
      },
      MuiCardActions: {
        styleOverrides: { root: { flexWrap:'wrap', gap:8, borderTop:'1px solid ' + tokens.line,
          padding:compactMode ? 10 : 16, '& > :not(:first-of-type)': { marginLeft:0 } } },
      },
      MuiDialogActions: {
        styleOverrides: {
          root: { borderTop:'1px solid ' + tokens.line, padding:12, paddingBottom:'max(12px, env(safe-area-inset-bottom))', flexWrap:'wrap', gap:8, '& > :not(:first-of-type)': { marginLeft:0 }, '& .MuiButton-root': { minHeight: 44 } },
        },
      },
      MuiListItemButton: {
        styleOverrides: {
          root: {
            '&.Mui-selected': { backgroundColor: tokens['accent-soft'], color: tokens.accent },
            '&.Mui-selected:hover': { backgroundColor: alpha(tokens.accent, .14) },
          },
        },
      },
      MuiToggleButtonGroup: {
        styleOverrides: { root: {
          padding: 4, gap: 2, borderRadius: radii.pill, backgroundColor: tokens['surface-container'],
          '& .MuiToggleButtonGroup-grouped': {
            border: 0, borderRadius: radii.pill, margin: 0, textTransform: 'none', paddingInline: 14,
            '&.Mui-selected': { backgroundColor: tokens['accent-soft'], color: tokens.accent, fontWeight: 600, boxShadow: 'none' },
          },
        } },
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
            borderBottom: '1px solid ' + tokens.line,
          },
          head: {
            backgroundColor: tokens.canvas,
            fontWeight: 600,
            color: tokens.ink,
          },
        },
      },
      MuiChip: {
        styleOverrides: {
          root: {
            fontSize:rem(sizes.status), lineHeight:leading.action, height:'auto', minHeight:'1.85em',
            '&.MuiChip-clickable': { border:'1px solid currentColor', minHeight:36, borderRadius:radii.pill,
              '@media (pointer: coarse)': { minHeight:44 } },
            '& .MuiChip-label': { whiteSpace:'normal', overflowWrap:'anywhere', py:'0.15em', paddingInline:'0.75em' },
            borderRadius: radii.pill,
          },
          filled: {
            '&.MuiChip-colorDefault': {
              backgroundColor: tokens['disabled-bg'],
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
            ...Object.fromEntries(Object.entries(radii).map(([name, value]) => ['--radius-' + name, value + 'px'])),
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
            '--rehab-nav-bg': tokens['accent-soft'],
            '--rehab-nav-ink': tokens.accent,
            colorScheme: dark ? 'dark' : 'light',
          },
          ...(workspace && {
            // Floating labels assume a fixed control height. Give them a separate line at high zoom.
            'header.MuiAppBar-root, nav[data-role-dock]': { backgroundColor: navSurface },
            '@supports ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))': {
              '@media screen and (forced-colors: none) and (prefers-contrast: no-preference)': {
                'header.MuiAppBar-root, nav[data-role-dock]': {
                  backgroundColor: alpha(navSurface, .91),
                  backdropFilter: 'saturate(145%) blur(18px)',
                  WebkitBackdropFilter: 'saturate(145%) blur(18px)',
                  '@media (prefers-reduced-transparency: reduce)': {
                    backgroundColor: navSurface, backdropFilter: 'none', WebkitBackdropFilter: 'none',
                  },
                },
              },
            },
            'main': { containerName: 'workspace', containerType: 'inline-size' },
            '@container workspace (max-width: 12rem)': {
              '.MuiAlert-root.MuiPaper-root': { paddingInline:12, columnGap:8 },
              'button.MuiButton-root, a.MuiButton-root': { paddingInline:'0.5em' },
              '.MuiCardActions-root, .MuiDialogActions-root': {
                '& > .MuiButton-root': { flexBasis:'100%' },
              },
            },
            '@container workspace (max-width: 18rem)': {
              '.MuiFormControl-root > .MuiInputLabel-root.MuiInputLabel-outlined': {
                position: 'static', transform: 'none', whiteSpace:'normal', maxWidth:'100%', overflowWrap:'anywhere',
                fontSize:rem(sizes.secondary), lineHeight:1.5, marginBottom:'0.3em',
              },
              '.MuiFormControl-root > .MuiInputLabel-outlined + .MuiOutlinedInput-root fieldset': {
                top:0, '& legend': { display:'none' },
              },
              '.MuiFormControl-root': { maxWidth:'100%' },
            },
            // Keep nested content flat. Explicit outlines still mark selectable rows.
            'main .MuiPaper-root .MuiPaper-elevation1:not(.MuiAlert-root, .MuiAppBar-root)': {
              boxShadow: 'none',
            },
            'main .MuiPaper-root:not(.MuiPaper-rounded)': { borderRadius: 0 },
            'main :is(button, a, input, textarea, [tabindex], summary):focus-visible': {
              scrollMarginBlockStart: 'var(--patient-tabs-height, 0px)',
              scrollMarginBlockEnd: 'var(--bottom-bar, 0px)',
            },
            'main summary': {
              minHeight:44, paddingBlock:'0.55em', overflowWrap:'anywhere',
              '&:focus-visible': {outline:'2px solid ' + tokens.accent, outlineOffset:2},
            },
            'main h1.MuiTypography-root': {
              ...pageTitle, letterSpacing:'-.025em', overflowWrap:'anywhere', textWrap:'balance',
              '@container workspace (max-width: 16rem)': {
                // At high zoom give the full text size the space used by decorative icons.
                '& > svg[aria-hidden="true"]': { display: 'none' },
              },
            },
            'main h2.MuiTypography-root': { ...responsive('section'), fontWeight:weights.medium, lineHeight:leading.heading },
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
      MuiOutlinedInput: { styleOverrides: { root: {
        borderRadius: radii.control,
        backgroundColor: tokens['surface-low'],
        '&.Mui-focused:not(.Mui-error, .Mui-disabled)': {
          backgroundColor: tokens['surface-lowest'],
          boxShadow: '0 0 0 3px ' + alpha(tokens.accent, .14),
        },
        '&:not(.Mui-error, .Mui-focused, .Mui-disabled, :hover) .MuiOutlinedInput-notchedOutline': {
          borderColor: tokens.line,
        },
      } } },
      MuiTextField: {
        styleOverrides: {
          root: {
            '& .MuiOutlinedInput-root': {
              borderRadius: radii.control,
              '&:hover:not(.Mui-error, .Mui-disabled) .MuiOutlinedInput-notchedOutline': {
                borderColor: primaryPalette.main,
              },
              '&.Mui-focused:not(.Mui-error, .Mui-disabled) .MuiOutlinedInput-notchedOutline': {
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
            ...responsive('section'), lineHeight: leading.heading, fontWeight: weights.strong, overflowWrap: 'anywhere',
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
        easeInOut: 'cubic-bezier(.22, .68, .25, 1)',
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
