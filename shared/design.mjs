// Shared semantic roles. Status is independent of brand; chart series are not risk levels.
const light = {
  surface:'#FFFFFF', muted:'#575361', line:'#E4DFE5', disabled:'#625E68', 'disabled-bg':'#ECE9EE',
  sage:'#196343', 'sage-soft':'#E2F5EA', butter:'#805408', 'butter-soft':'#FFF2CF',
  mist:'#235987', 'mist-soft':'#E4F1FF', danger:'#A6343E', 'danger-soft':'#FCE8EA',
  chart:'#245DA2', 'chart-alt':'#19705A', 'chart-third':'#924D12', 'on-accent':'#FFFFFF',
};
const dark = {
  surface:'#1F2937', canvas:'#111827', ink:'#F3F4F6', muted:'#C4CBD6', line:'#455268',
  disabled:'#ADB8C8', 'disabled-bg':'#344154',
  sage:'#91DBB4', 'sage-soft':'#153E33', butter:'#FFCE79', 'butter-soft':'#46341B',
  mist:'#A4D1FF', 'mist-soft':'#1B3855', danger:'#FFACB0', 'danger-soft':'#50262F',
  chart:'#90CAFF', 'chart-alt':'#91DBB4', 'chart-third':'#FFCA91',
};
export const palettes = {
  peach: {
    light:{...light, canvas:'#FCF9F4', ink:'#24212B', accent:'#9E3B4A', 'accent-soft':'#FCEBEF', hover:'#812D40'},
    dark:{...dark, accent:'#FFB0B5', 'accent-soft':'#4B2A36', hover:'#EFA0A8', 'on-accent':'#30191E'},
  },
  candy: {
    light:{...light, canvas:'#FDF8FF', ink:'#231E2E', muted:'#574F66', accent:'#9E2B5B', 'accent-soft':'#FFE8F1', hover:'#802149'},
    dark:{...dark, accent:'#FF9FCD', 'accent-soft':'#4E253D', hover:'#EF8DBF', 'on-accent':'#2D1526'},
  },
  professional: {
    light:{...light, canvas:'#F7F6F4', ink:'#111827', muted:'#545C6B', accent:'#563391', 'accent-soft':'#EEE8FA', hover:'#492879'},
    dark:{...dark, accent:'#BAA6E4', 'accent-soft':'#39304D', hover:'#D3C1F9', 'on-accent':'#211532'},
  },
};

// Nominal CSS pixels at a 16px browser default. Reading scale never depends on palette.
export const typography = {
  family: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC", Arial, sans-serif',
  sizes: {
    metric: 28, page: 22, section: 18, object: 17, body: 16, reading: 18,
    action: 16, table: 14, secondary: 14, caption: 13, status: 14, nav: 13,
  },
  desktop: {metric: 32, page: 26, section: 20, reading: 17, action: 15},
  leading: {heading: 1.35, body: 1.6, reading: 1.7, action: 1.45},
  weights: {regular: 400, medium: 600, strong: 700},
  scales: {system: 1, standard: 1, comfortable: 1.125, large: 1.25},
};
