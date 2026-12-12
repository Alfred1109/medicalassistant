const theme = require('./utils/theme');

App({
  theme,
  onLaunch() { theme.listen(); },
});
