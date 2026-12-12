import { palettes as design } from '../shared/design';
import { useTheme } from '@mui/material/styles';
import { useEffect, useState } from 'react';
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControlLabel, MenuItem, Radio, RadioGroup, Stack, TextField, Typography,
} from '@mui/material';
import { useFormExit, formDialogSx } from '../hooks/useFormExit';
import { factoryDefaults, useInterface, type InterfacePreferences, type PlatformPreferences } from './InterfaceProvider';
import { fields, palettes } from './appearance';

type Key = keyof InterfacePreferences;
type Draft = Partial<PlatformPreferences>;

export function useAppearanceGuard() {
  const [dirty, setDirty] = useState(false);
  const { saving } = useInterface();
  const exit = useFormExit(dirty, saving, () => setDirty(false));
  return { ...exit, setDirty };
}

export default function AppearancePanel({ admin = false, platformEntry = false, guard }: {
  admin?: boolean; platformEntry?: boolean; guard: ReturnType<typeof useAppearanceGuard>
}) {
  const { appearance, text, saving, save, savePlatform, reload, loadFailed } = useInterface();
  const mode = useTheme().palette.mode;
  const [platform, setPlatform] = useState(admin && platformEntry);
  const [draft, setDraft] = useState<Draft>({});
  const [confirm, setConfirm] = useState(false);
  const [result, setResult] = useState<'saved' | 'failed' | 'conflict'>();
  const attempted = result === 'conflict' || result === 'failed';

  const original: Draft | undefined = platform ? appearance?.platform : appearance?.overrides;
  const values = { ...original, ...draft };
  const dirty = !!original && fields.some(key => values[key] !== original[key]);
  const { setDirty } = guard;
  useEffect(() => { setDirty(dirty); }, [dirty, setDirty]);

  if (loadFailed) return <Alert severity="error" action={<Button onClick={reload}>{text('重试','Retry')}</Button>}>
    {text('未能读取外观设置，暂时使用初始外观。','Appearance unavailable. Using initial settings.')}
  </Alert>;
  if (!appearance) return <Typography role="status">{text('正在读取外观设置…','Loading appearance…')}</Typography>;
  const { overrides, defaults } = appearance;
  // Keep only actual edits. A language change in the header must not be overwritten by an older form.
  const update = (next: Draft) => {
    setDraft(Object.fromEntries(fields.filter(key => next[key] !== original?.[key]).map(key => [key, next[key]])));
    setResult(undefined);
  };
  const switchScope = (next: boolean) => guard.requestChange(() => {
    setPlatform(next);
    setDraft({});
    guard.setDirty(false);
    setResult(undefined);
  });
  const submit = async () => {
    setConfirm(false);
    setResult(undefined);
    try {
      if (platform) {
        await savePlatform({ ...appearance.platform, ...values });
      } else {
        const changes = Object.fromEntries(fields.filter(key => values[key] !== undefined && values[key] !== overrides[key])
          .map(key => [key, values[key]]));
        await save(changes, fields.filter(key => values[key] === undefined && overrides[key] !== undefined));
      }
      setDraft({});
      guard.setDirty(false);
      setResult('saved');
    } catch (error) {
      setResult((error as { response?: { status?: number } }).response?.status === 409 ? 'conflict' : 'failed');
    }
  };

  const paletteNames = {
    peach: text('蜜桃奶酪鼠尾草','Peach & Sage'), candy: text('梦幻糖果色','Dreamy Candy'),
    professional: text('专业工作台','Professional'), role: text('按角色推荐','Role defaults'),
  };
  const samples = (name: PlatformPreferences['palette']) => {
    if (name === 'role') return [design.peach[mode].accent, design.professional[mode].accent];
    const colors = design[name][mode];
    return [colors.accent, colors['accent-soft'], colors['sage-soft']];
  };
  const modes = { light: text('浅色','Light'), dark: text('深色','Dark'), auto: text('跟随系统','System') };
  const readings: Record<InterfacePreferences['reading'], string> = {
    system: text('跟随系统字号','System text size'), standard: text('标准阅读','Standard'),
    comfortable: text('舒适阅读','Comfortable'), large: text('大字阅读','Large'),
  };
  const languages = { 'zh-CN': '简体中文', 'en-US': 'English' };
  const proposed = { ...appearance.platform, ...values };
  const flag: Record<string, string> = { true: text('开启','On'), false: text('关闭','Off') };
  const option = (key: Exclude<Key, 'palette'>, label: string, options: Record<string, string>) =>
    <TextField select fullWidth size="small" label={label} value={String(values[key] ?? 'inherit')}
      disabled={saving || attempted} onChange={({target: {value}}) => {
        const selected = value === 'inherit' ? undefined : value === 'true' ? true : value === 'false' ? false : value;
        update({ ...values, [key]: selected });
      }}>
      {!platform && <MenuItem value="inherit">{text('跟随平台','Inherit')} · <Box component="span" sx={{display:'inline-block', maxWidth:'100%'}}>{options[String(defaults[key])]}</Box></MenuItem>}
      {Object.entries(options).map(([value, name]) => <MenuItem key={value} value={value}>{name}</MenuItem>)}
    </TextField>;

  return <Stack spacing={2.5} sx={{ maxWidth: 900, overflowWrap: 'anywhere' }}>
    {admin && <Stack direction="row" useFlexGap flexWrap="wrap" gap={1}>
      {[true, false].map(isDefault => <Button key={String(isDefault)} aria-pressed={platform === isDefault}
        variant={platform === isDefault ? 'outlined' : 'text'} disabled={saving}
        onClick={() => { if (platform !== isDefault) switchScope(isDefault); }}>
        {isDefault ? text('平台默认','Platform defaults') : text('我的外观','My appearance')}
      </Button>)}
    </Stack>}
    <Box>
      <Typography variant="h6" component="h2">{platform ? text('平台默认外观','Default workspace appearance') : text('个人外观','Personal appearance')}</Typography>
      <Typography variant="body2" color="text.secondary">
        {platform ? text('配色、显示模式和阅读模式适用于 Web、H5 和微信小程序，其他设置适用于 Web 和 H5。个人选择优先。','Color, display and reading modes apply to Web, mobile Web and WeChat. Other settings are Web only. Personal choices take priority.')
          : text('只影响当前账号，跨设备同步。未单独选择的项目跟随平台。','Synced across devices for this account. Unchanged items follow the platform.')}
      </Typography>
    </Box>
    <Box component="fieldset" sx={{ m: 0, p: 0, border: 0, minWidth: 0 }}>
      <Typography component="legend" variant="subtitle1" sx={{ mb: 1 }}>{text('界面配色','Color theme')}</Typography>
      <RadioGroup aria-label={text('界面配色','Color theme')} value={values.palette ?? 'inherit'} onChange={(_, value) =>
        update({ ...values, palette: value === 'inherit' ? undefined : value as PlatformPreferences['palette'] })}
        sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 188px), 1fr))', gap: 1 }}>
        {([platform ? 'role' : 'inherit', ...palettes] as const).map(key => {
          const sample = key === 'inherit' ? defaults.palette : key;
          const selected = key === (values.palette ?? 'inherit');
          return <FormControlLabel key={key} value={key} disabled={saving || attempted} control={<Radio size="small" />}
            sx={{ m: 0, py: 1, pr: 1, border: 1, borderColor: selected ? 'primary.main' : 'divider',
              borderRadius: '12px', bgcolor: selected ? 'action.selected' : undefined }}
            label={<Box component="span">
              <Stack component="span" direction="row" spacing={0.5} sx={{ mb: 0.5 }} aria-hidden>
                {samples(sample).map(color => <Box key={color} component="span" sx={{
                  bgcolor: color, width: 14, height: 14, border: '1px solid #8886', borderRadius: '50%',
                }} />)}
              </Stack>
              {key === 'inherit' ? text('跟随平台','Inherit') : paletteNames[key]}
              {key === 'inherit' && <Typography component="span" display="block" variant="caption">{paletteNames[sample]}</Typography>}
            </Box>} />;
        })}
      </RadioGroup>
      {values.palette === 'role' && <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
        {text('患者使用蜜桃奶酪鼠尾草，工作人员使用专业工作台。','Peach & Sage for patients, Professional for staff.')}
      </Typography>}
    </Box>
    <Box sx={{ display: 'grid', gap: 2.5, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 310px), 1fr))' }}>
      {option('theme', text('显示模式','Display mode'), modes)}
      {option('reading', text('阅读模式','Reading mode'), readings)}
      {option('language', text('语言','Language'), languages)}
      {option('compactMode', text('紧凑模式','Compact spacing'), flag)}
      {option('enableAnimations', text('动画效果','Animations'), flag)}
    </Box>
    <Typography variant="body2" color="text.secondary">
      {text('阅读模式不随配色改变。跟随系统字号使用浏览器默认文字大小。设备开启减弱动态时，优先减少动画。','Text size is independent of color. System text size uses the browser default. Reduced motion takes priority.')}
    </Typography>
    {result === 'saved' && <Alert severity="success">{platform
      ? text('平台默认已保存。其他账号下次加载工作台时生效。','Defaults saved. Other accounts will see changes on reload.')
      : text('个人外观已保存。','Personal appearance saved.')}</Alert>}
    {attempted && <Alert severity="warning" action={<Button onClick={() => guard.requestChange(() => {
      setDraft({}); setResult(undefined); guard.setDirty(false); reload();
    })}>{text('重新读取','Reload')}</Button>}>
      {result === 'conflict' ? text('设置已在别处更新，请重新读取后核对。','Settings changed elsewhere. Reload to review.')
        : text('未能确认保存结果。请重新读取后核对。','Save not confirmed. Reload to check.')}
    </Alert>}
    <Stack direction="row" gap={1} flexWrap="wrap" useFlexGap>
      <Button variant="contained" disabled={!dirty || saving || attempted}
        onClick={() => platform ? setConfirm(true) : void submit()}>
        {saving ? text('正在保存…','Saving…') : platform ? text('保存平台默认','Save defaults') : text('保存个人外观','Save my appearance')}
      </Button>
      <Button disabled={saving || attempted} onClick={() => update(platform ? factoryDefaults : {})}>
        {platform ? text('重置为初始值','Reset form') : text('全部跟随平台','Inherit all')}
      </Button>
    </Stack>
    <Dialog open={confirm} onClose={() => setConfirm(false)} sx={formDialogSx}>
      <DialogTitle>{text('更改平台默认外观？','Change platform defaults?')}</DialogTitle>
      <DialogContent>
        <Typography>{text('所有使用平台默认值的账号都会受到影响，个人选择不变。','Affects all accounts using defaults. Personal choices are unchanged.')}</Typography>
        <Typography sx={{ mt: 2 }}>{[paletteNames[proposed.palette], modes[proposed.theme], readings[proposed.reading], languages[proposed.language],
          text('紧凑','Compact') + ' ' + flag[String(proposed.compactMode)],
          text('动画','Animations') + ' ' + flag[String(proposed.enableAnimations)]].join(' · ')}</Typography>
      </DialogContent>
      <DialogActions>
        <Button autoFocus onClick={() => setConfirm(false)}>{text('取消','Cancel')}</Button>
        <Button variant="contained" onClick={() => void submit()}>{text('确认更改','Confirm change')}</Button>
      </DialogActions>
    </Dialog>
  </Stack>;
}
