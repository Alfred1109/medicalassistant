import { useMemo } from 'react';
import { Link, Outlet } from 'react-router-dom';
import { alpha, Box, Button, Container, MenuItem, Paper, Select, Stack, Typography, useMediaQuery } from '@mui/material';
import { darken, ThemeProvider } from '@mui/material/styles';
import { ArrowBack, MonitorHeartOutlined } from '@mui/icons-material';
import { useInterface } from '../../interface/InterfaceProvider';
import LanguageSwitch from '../../interface/LanguageSwitch';
import { createMedicalTheme, type PatientPalette } from '../../theme';
import rehabilitation from './assets/rehabilitation.webp';

export default function AuthPage() {
  const { patientPalette, setPatientPalette, preferences, text } = useInterface();
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const { language, compactMode, enableAnimations } = preferences;
  const theme = useMemo(() => createMedicalTheme({
    patientPalette, language, compactMode, animate: enableAnimations && !reducedMotion,
  }), [patientPalette, language, compactMode, enableAnimations, reducedMotion]);

  return (
    <ThemeProvider theme={theme}>
      <Box
        component="main"
        sx={{
          minHeight: '100dvh',
          display: 'grid',
          alignItems: 'center',
          bgcolor: 'background.default',
          color: 'text.primary',
          '& .MuiButton-root.Mui-focusVisible, & .MuiSelect-select:focus-visible': {
            outline: '2px solid',
            outlineColor: 'primary.dark',
            outlineOffset: '3px',
          },
        }}
      >
        <Container
          maxWidth={false}
          sx={{ maxWidth: { xs: 520, md: 1056 }, px: { xs: 2, sm: 3, md: 5 }, py: { xs: 1.5, md: 4 } }}
        >
          <Stack
            component="header"
            direction="row"
            useFlexGap
            sx={{
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 0.5,
              mb: { xs: 1, md: 3 },
              '& .MuiButton-root': { minHeight: 40 },
            }}
          >
            <Button
              component={Link}
              to="/"
              color="inherit"
              size="small"
              startIcon={<ArrowBack />}
              sx={{ px: 0.5, color: 'text.secondary' }}
            >
              {text('返回首页', 'Back to home')}
            </Button>
            <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5 }}>
              <Select<PatientPalette>
                size="small"
                value={patientPalette}
                onChange={(event) => setPatientPalette(event.target.value as PatientPalette)}
                inputProps={{ 'aria-label': text('界面配色', 'Color theme') }}
                sx={{ minHeight: 40, bgcolor: 'background.paper', fontSize: '0.8125rem' }}
              >
                <MenuItem value="peach">{text('蜜桃奶酪鼠尾草', 'Peach & Sage')}</MenuItem>
                <MenuItem value="candy">{text('梦幻糖果色', 'Dreamy Candy')}</MenuItem>
              </Select>
              <LanguageSwitch />
            </Stack>
          </Stack>

          <Box sx={{
            display: 'grid',
            gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1.12fr) minmax(0, 1fr)' },
            alignItems: 'center',
            gap: { xs: 1.5, md: 5 },
          }}>
            <Box sx={(theme) => ({
              display: 'flex',
              flexDirection: { xs: 'row', md: 'column' },
              alignItems: { xs: 'center', md: 'stretch' },
              justifyContent: 'space-between',
              gap: { xs: 1.5, md: 1 },
              px: { xs: 2, md: 3 },
              py: { md: 3 },
              borderRadius: { xs: '16px', md: '28px' },
              background: `linear-gradient(145deg, ${theme.palette.primary.light}, ${theme.palette.background.default} 60%, ${theme.palette.secondary.light})`,
            })}>
              <Stack direction="row" spacing={1.25} alignItems="center">
                <Box sx={{
                  width: 40, height: 40, flexShrink: 0, display: 'grid', placeItems: 'center',
                  borderRadius: '12px', color: 'primary.dark', bgcolor: 'background.paper',
                }}>
                  <MonitorHeartOutlined aria-hidden="true" />
                </Box>
                <Box>
                  <Typography component="p" fontWeight={750} sx={{ lineHeight: 1.25 }}>RehabAssist</Typography>
                  <Typography component="p" variant="body2" color="text.secondary">
                    {text('康复平台', 'Rehabilitation Platform')}
                  </Typography>
                </Box>
              </Stack>
              <Box
                component="img"
                src={rehabilitation}
                alt=""
                width={960}
                height={960}
                decoding="async"
                sx={{
                  display: 'block',
                  alignSelf: 'center',
                  width: { xs: 76, sm: 86, md: '100%' },
                  maxWidth: 400,
                  height: 'auto',
                  flexShrink: 0,
                }}
              />
            </Box>

            <Box>
              <Paper
                variant="outlined"
                sx={(theme) => ({
                  p: { xs: 2, sm: 4 },
                  borderRadius: { xs: '20px', md: '24px' },
                  boxShadow: `0 12px 36px ${alpha(theme.palette.text.primary, 0.06)}`,
                  '& .MuiTypography-h5': {
                    fontSize: { xs: 24, sm: 30 },
                    lineHeight: 1.25,
                    letterSpacing: '-0.02em',
                  },
                  '& .MuiButton-contained, & .MuiButton-outlined': {
                    minHeight: 48,
                    fontSize: 15,
                  },
                  '& .MuiButton-containedPrimary:not(.Mui-disabled)': {
                    bgcolor: 'primary.dark',
                    '&:hover': {
                      bgcolor: darken(theme.palette.primary.dark, 0.08),
                      boxShadow: `0 4px 14px ${alpha(theme.palette.primary.dark, 0.28)}`,
                    },
                  },
                  '& .MuiButton-textPrimary:not(.Mui-disabled), & .MuiButton-outlinedPrimary:not(.Mui-disabled)': {
                    color: 'primary.dark',
                  },
                })}
              >
                <Outlet />
              </Paper>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', textAlign: 'center', mt: 1.5 }}>
                {text('受控会话 · 医疗数据按角色授权访问', 'Protected session · Role-based clinical data access')}
              </Typography>
            </Box>
          </Box>
        </Container>
      </Box>
    </ThemeProvider>
  );
}
