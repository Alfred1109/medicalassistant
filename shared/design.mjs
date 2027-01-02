// Shared semantic roles (Material Design 3 tonal surface ladder + containers).
// Status is independent of brand; chart series are not risk levels.
const light = {
  nav:'#FFFFFF', surface:'#FFFFFF',
  'surface-lowest':'#FFFFFF', 'surface-low':'#F7F8FC', 'surface-container':'#F1F3F8',
  'surface-high':'#EBEFF6', 'surface-highest':'#E4E8F1',
  lavender:'#7042AB', 'lavender-soft':'#F2EAFF', muted:'#5A5D68', line:'#E2E5EE', disabled:'#60616A', 'disabled-bg':'#ECECF0',
  sage:'#196343', 'sage-soft':'#DFF4E8', butter:'#805408', 'butter-soft':'#FFF1CC',
  mist:'#235987', 'mist-soft':'#E1F0FF', danger:'#A6343E', 'danger-soft':'#FDE7EA',
  chart:'#0965CE', 'chart-alt':'#087967', 'chart-third':'#AC5500', 'on-accent':'#FFFFFF',
};
const dark = {
  nav:'#1A1D24', surface:'#1A1D24',
  'surface-lowest':'#0E1015', 'surface-low':'#161920', 'surface-container':'#1E222B',
  'surface-high':'#252A35', 'surface-highest':'#2D3340',
  lavender:'#D6BBFF', 'lavender-soft':'#392653', canvas:'#101218', ink:'#F3F5F8', muted:'#C2C9D6', line:'#343B4A',
  disabled:'#ADB8C8', 'disabled-bg':'#2D3545',
  sage:'#91DBB4', 'sage-soft':'#153E33', butter:'#FFCE79', 'butter-soft':'#46341B',
  mist:'#A4D1FF', 'mist-soft':'#1B3855', danger:'#FFACB0', 'danger-soft':'#50262F',
  chart:'#90CAFF', 'chart-alt':'#91DBB4', 'chart-third':'#FFCA91',
};
export const palettes = {
  // Keep the persisted peach key for existing accounts. Blossom is decorative;
  // use accent for labels and for controls with white text.
  peach: {
    light: {
      ...light,
      canvas:'#FCF4F7', nav:'#FCF4F7', surface:'#FFFFFF',
      'surface-lowest':'#FFFFFF', 'surface-low':'#FDF7F9', 'surface-container':'#F8EEF2',
      'surface-high':'#F3E5EB', 'surface-highest':'#ECDAE2',
      ink:'#1D1B1E', muted:'#635560', line:'#ECD9E2',
      blossom:'#FF6B9D', petal:'#FFB3C7',
      accent:'#C41E5E', 'accent-soft':'#FCE8F0', hover:'#A3164D',
      danger:'#AC2819', 'danger-soft':'#FFEDE7',
      sage:'#20634A', 'sage-soft':'#E1F4EA', butter:'#934711', 'butter-soft':'#FFEED9',
      chart:'#7848B6', 'chart-alt':'#087F83', 'chart-third':'#36744F',
    },
    dark: {
      ...dark,
      canvas:'#141016', nav:'#1C161E', surface:'#211A23',
      'surface-lowest':'#0F0C11', 'surface-low':'#1A141C', 'surface-container':'#231C26',
      'surface-high':'#2C2330', 'surface-highest':'#352A39',
      line:'#42323D', ink:'#FFF5F9', muted:'#D4C1CD',
      blossom:'#FF86AC', petal:'#78324D',
      accent:'#FF98BE', 'accent-soft':'#4F2038', hover:'#FFB2CE', 'on-accent':'#30121F',
      danger:'#FFA58D', 'danger-soft':'#50241D',
      chart:'#D0ABFF', 'chart-alt':'#6BDCE2', 'chart-third':'#90E4AF',
    },
  },
  candy: {
    light: {
      ...light,
      canvas:'#F6F3FA', nav:'#F6F3FA',
      'surface-lowest':'#FFFFFF', 'surface-low':'#FAF7FC', 'surface-container':'#F2EDF7',
      'surface-high':'#EAE3F2', 'surface-highest':'#E2D8EC',
      ink:'#211C2B', muted:'#574F66', line:'#E2DCEB',
      accent:'#9E2B5B', 'accent-soft':'#FDE7F0', hover:'#802149',
    },
    dark: {
      ...dark,
      canvas:'#131018', nav:'#1B1722', surface:'#201B28',
      'surface-lowest':'#0E0B12', 'surface-low':'#18141F', 'surface-container':'#211C2A',
      'surface-high':'#2A2435', 'surface-highest':'#332C40',
      line:'#3E364D',
      accent:'#FF9FCD', 'accent-soft':'#4E253D', hover:'#EF8DBF', 'on-accent':'#2D1526',
    },
  },
  professional: {
    light: {
      ...light,
      canvas:'#F2F5FB', nav:'#F2F5FB',
      'surface-lowest':'#FFFFFF', 'surface-low':'#F7F9FD', 'surface-container':'#EEF2F9',
      'surface-high':'#E6ECF6', 'surface-highest':'#DDE5F2',
      ink:'#10141B', muted:'#505A6B', line:'#DCE2EE',
      accent:'#0A58BE', 'accent-soft':'#E4EFFF', hover:'#074699',
    },
    dark: {
      ...dark,
      canvas:'#0F1218', nav:'#161A22', surface:'#1B202A',
      'surface-lowest':'#0A0D12', 'surface-low':'#141820', 'surface-container':'#1C212B',
      'surface-high':'#242A36', 'surface-highest':'#2D3443',
      line:'#323A4A',
      accent:'#85C1FF', 'accent-soft':'#173554', hover:'#A6D2FF', 'on-accent':'#07192D',
    },
  },
};

// Nominal CSS pixels at a 16px browser default. Reading scale never depends on palette.
export const typography = {
  family: '-apple-system, BlinkMacSystemFont, "PingFang SC", Inter, "Segoe UI", Roboto, "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC", Arial, sans-serif',
  sizes: {
    metric: 32, page: 28, section: 20, object: 17, body: 16, reading: 18,
    action: 16, table: 14, secondary: 14, caption: 13, status: 14, nav: 13,
  },
  desktop: {metric: 36, page: 32, section: 22, reading: 17, action: 15},
  leading: {heading: 1.35, body: 1.6, reading: 1.7, action: 1.45},
  weights: {regular: 400, medium: 600, strong: 700},
  scales: {system: 1, standard: 1, comfortable: 1.125, large: 1.25},
};

// Material Design 3 shape scale (CSS pixels at the reference viewport).
// Small(8) < Medium(12) < Large(16) < ExtraLarge(28), plus Full(9999) for pills.
export const radii = { panel: 16, control: 12, inset: 8, icon: 12, dialog: 28, bubble: 20, tail: 4, pill: 9999 };
