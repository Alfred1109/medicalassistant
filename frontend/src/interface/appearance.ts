import { defaultInterfacePreferences, type Appearance, type InterfacePreferences, type PlatformPreferences } from './InterfaceProvider';

export const fields = Object.keys(defaultInterfacePreferences) as (keyof InterfacePreferences)[];
export const palettes = ['peach', 'candy', 'professional'] as const;

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function decode(value: unknown): Partial<InterfacePreferences> {
  if (!isObject(value)) throw new Error('No preferences');
  const data: Partial<InterfacePreferences> = {};
  if (value.language === 'zh-CN' || value.language === 'en-US') data.language = value.language;
  if (value.language === 'zh-TW') data.language = 'zh-CN'; // Same fallback as the previous Web client.
  if (value.theme === 'light' || value.theme === 'dark' || value.theme === 'auto') data.theme = value.theme;
  if (value.reading === 'system' || value.reading === 'standard' || value.reading === 'comfortable' || value.reading === 'large') {
    data.reading = value.reading;
  }
  if (typeof value.compactMode === 'boolean') data.compactMode = value.compactMode;
  if (typeof value.enableAnimations === 'boolean') data.enableAnimations = value.enableAnimations;
  if (value.palette === 'professional' || value.palette === 'peach' || value.palette === 'candy') data.palette = value.palette;
  return data;
}

function revision(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid revision');
  return value;
}

export function readPlatform(value: unknown) {
  if (!isObject(value) || !isObject(value.ui)) throw new Error('Missing platform settings');
  const role = value.role_palette;
  if (role !== 'professional' && role !== 'peach') throw new Error('Invalid role palette');
  const ui = value.ui;
  const raw = decode(ui);
  const platform: PlatformPreferences = { ...defaultInterfacePreferences, ...raw };
  if (value.ui.palette === 'role') platform.palette = 'role';
  if (fields.some(key => !(key === 'reading' && !(key in ui)) && ui[key] !== platform[key])) {
    throw new Error('Incomplete platform settings');
  }
  const defaults = { ...platform, palette: platform.palette === 'role' ? role : platform.palette };
  return { platform, defaults, platformRevision: revision(value.revision) };
}

export function readAppearance(value: unknown): Appearance {
  if (!isObject(value)) throw new Error('Invalid settings');
  return { ...readPlatform(value.platform), revision: revision(value.ui_revision), overrides: decode(value.ui) };
}
