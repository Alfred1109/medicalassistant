const { getSession } = require('../../services/api');
const { returnToRoleHome } = require('../../services/navigation');

Component({
  properties: { main: { type: Boolean, value: false } },
  data: { visible: false, label: '返回上一页' },
  lifetimes: { attached() { this.refresh(); } },
  pageLifetimes: { show() { this.refresh(); } },
  observers: { main() { this.refresh(); } },
  methods: {
    refresh() {
      const pages = getCurrentPages();
      // A normal page stack already has the native WeChat back button.
      this.setData({ visible: !this.data.main && pages.length === 1, label: '返回首页' });
    },
    back() {
      if (this._leaving) return;
      const pages = getCurrentPages();
      const page = pages[pages.length - 1];
      if (!page) return;
      const state = page.navigationState?.();
      if (state === 'pending') return wx.showToast({ title: '正在提交，请稍候', icon: 'none' });
      const leave = () => {
        const current = getCurrentPages();
        if (current.length !== pages.length || current.some((item, index) => item !== pages[index])) return;
        if (page.navigationState?.() === 'pending') return wx.showToast({ title: '正在提交，请稍候', icon: 'none' });
        this._leaving = true;
        const fallback = () => { this._leaving = false; returnToRoleHome(getSession()?.role, true); };
        if (current.length < 2) return fallback();
        wx.navigateBack({ delta: 1, fail: fallback, complete: () => { this._leaving = false; } });
      };
      if (state !== 'draft') return leave();
      this._leaving = true;
      wx.showModal({ title: '放弃未保存的内容？', content: '返回会关闭正在填写的页面。', confirmText: '放弃填写', cancelText: '继续填写',
        success: result => { this._leaving = false; if (result.confirm) leave(); },
        fail: () => { this._leaving = false; } });
    },
  },
});
