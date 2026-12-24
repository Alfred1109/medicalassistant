const topics = require('./topics');

Page({
  data: { topics, query: '', expanded: '', themeClass: '' },
  onShow() {
    getApp().theme.syncPageTheme(this);
  },
  search(event) {
    const query = event.detail.value;
    const term = query.trim().toLowerCase();
    const matches = value => value.toLowerCase().includes(term);
    const results = topics.map(({ title, entries }) => ({
      title, entries: matches(title) ? entries : entries.filter(matches),
    })).filter(topic => topic.entries.length);
    this.setData({ query, topics: results, expanded: '', searching: !!term });
  },
  clear() {
    this.setData({ topics, query: '', expanded: '', searching: false });
  },
  toggle(event) {
    const title = event.currentTarget.dataset.title;
    this.setData({ expanded: this.data.expanded === title ? '' : title });
  },
});
