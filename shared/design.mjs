// Shared semantic roles. Status is independent of brand; chart series are not risk levels.
const light = {
  nav:'#FFFFFF', surface:'#FFFFFF', lavender:'#7042AB', 'lavender-soft':'#F2EAFF', muted:'#60616A', line:'#E3E4E9', disabled:'#60616A', 'disabled-bg':'#ECECF0',
  sage:'#196343', 'sage-soft':'#E2F5EA', butter:'#805408', 'butter-soft':'#FFF2CF',
  mist:'#235987', 'mist-soft':'#E4F1FF', danger:'#A6343E', 'danger-soft':'#FCE8EA',
  chart:'#0965CE', 'chart-alt':'#087967', 'chart-third':'#AC5500', 'on-accent':'#FFFFFF',
};
const dark = {
  nav:'#1C1C1E', surface:'#1C1C1E', lavender:'#D6BBFF', 'lavender-soft':'#392653', canvas:'#101114', ink:'#F3F4F6', muted:'#C4CBD6', line:'#455268',
  disabled:'#ADB8C8', 'disabled-bg':'#344154',
  sage:'#91DBB4', 'sage-soft':'#153E33', butter:'#FFCE79', 'butter-soft':'#46341B',
  mist:'#A4D1FF', 'mist-soft':'#1B3855', danger:'#FFACB0', 'danger-soft':'#50262F',
  chart:'#90CAFF', 'chart-alt':'#91DBB4', 'chart-third':'#FFCA91',
};
export const palettes = {
  // Keep the persisted peach key for existing accounts. Blossom is decorative;
  // use accent for labels and for controls with white text.
  peach: {
    light: {
      ...light, canvas:'#FFF8FA', ink:'#1D1D1F', muted:'#665963', line:'#EFDEE6',
      blossom:'#FF6B9D', petal:'#FFB3C7', nav:'#FFF6FA',
      accent:'#CD2164', 'accent-soft':'#FFF0F5', hover:'#AE174F',
      danger:'#AC2819', 'danger-soft':'#FFEDE7',
      sage:'#26664E', 'sage-soft':'#E5F5ED', butter:'#934711', 'butter-soft':'#FFF0DF',
      chart:'#7848B6', 'chart-alt':'#087F83', 'chart-third':'#36744F',
    },
    dark: {
      ...dark, surface:'#241F25', canvas:'#151217', line:'#483740', ink:'#FFF6FA', muted:'#D5C4CE',
      blossom:'#FF86AC', petal:'#78324D', nav:'#261C24',
      accent:'#FF98BE', 'accent-soft':'#51223A', hover:'#FFB2CE', 'on-accent':'#30121F',
      danger:'#FFA58D', 'danger-soft':'#50241D',
      chart:'#D0ABFF', 'chart-alt':'#6BDCE2', 'chart-third':'#90E4AF',
    },
  },
  candy: {
    light:{...light, canvas:'#F8F7FA', ink:'#231E2E', muted:'#574F66', accent:'#9E2B5B', 'accent-soft':'#FFE8F1', hover:'#802149'},
    dark:{...dark, accent:'#FF9FCD', 'accent-soft':'#4E253D', hover:'#EF8DBF', 'on-accent':'#2D1526'},
  },
  professional: {
    light:{...light, canvas:'#F3F5F9', ink:'#101114', muted:'#545C6B', accent:'#095EC4', 'accent-soft':'#E8F2FF', hover:'#064999'},
    dark:{...dark, accent:'#81BEFF', 'accent-soft':'#183654', hover:'#A2CFFF', 'on-accent':'#07192D'},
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

// CSS pixels at the reference viewport. Only surfaces share geometry; semantic
// pills, charts and native controls retain their own shapes.
export const radii = { panel: 20, control: 12, inset: 14, icon: 15, dialog: 22, bubble: 18, tail: 4 };
