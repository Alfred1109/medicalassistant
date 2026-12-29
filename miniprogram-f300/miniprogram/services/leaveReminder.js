module.exports = {
  syncLeaveReminder() {
    if (typeof wx === 'undefined' || !this._visible) return;
    const state = this.navigationState();
    if (this._leaveState === state) return;
    this._leaveState = state;
    if (state) wx.enableAlertBeforeUnload?.({ message: state === 'pending'
      ? '正在处理，请稍候。离开后请重新核对提交结果。' : '有尚未提交的内容，离开后本次填写会丢失。' });
    else wx.disableAlertBeforeUnload?.();
  },
  onHide() {
    this._visible = false;
    if (this._leaveState) wx.disableAlertBeforeUnload?.();
    this._leaveState = undefined;
  },
};
