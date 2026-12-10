const { request, getSession, getAccessToken } = require('../../../services/api');
const { apiBaseUrl } = require('../../../config');

const PAGE_SIZE = 100;
const educationPath = '/clinical/education';

function patientSessionKey() {
  const session = getSession();
  const id = session?.user?.id || session?.user?.actor_id;
  return session?.identityConfirmed && session.role === 'patient' && id ? `${id}|${session.sessionId}` : '';
}

function withNextLesson(course) {
  return { ...course, nextLesson: course.lessons?.find(lesson => !lesson.done)?.id || '' };
}

function removeTempFile(path) {
  if (path) wx.getFileSystemManager?.().unlink({ filePath: path, fail() {} });
}

Page({
  data: {
    openCourseId: '', openLessonId: '', plans: [], sourceCount: 0, total: 0, loading: false, loadingMore: false, loaded: false, hasMore: false,
    moreError: '', error: '', materials: [], courses: [], assignedLoading: false, assignedLoaded: false,
    assignedError: '', submissionError: '', savingAssignment: '', feedbackDrafts: {}, mediaFiles: {}, mediaLoading: '',
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    this.syncIdentity();
    return Promise.all([this.loadEducation(true), this.loadAssignedEducation()]);
  },
  onUnload() {
    this._sessionKey = '';
    this.clearMedia();
  },
  async onPullDownRefresh() {
    try { await this.onShow(); } finally { wx.stopPullDownRefresh(); }
  },
  syncIdentity() {
    const key = patientSessionKey();
    if (this._sessionKey !== key) {
      this._sessionKey = key;
      this.clearMedia();
      this.setData({
        openCourseId: '', openLessonId: '', plans: [], sourceCount: 0, total: 0, loading: false, loadingMore: false, loaded: false, hasMore: false,
        moreError: '', error: '', materials: [], courses: [], assignedLoading: false, assignedLoaded: false,
        assignedError: '', submissionError: '', savingAssignment: '', feedbackDrafts: {}, mediaFiles: {}, mediaLoading: '',
      });
    }
    return key;
  },
  isCurrent(key) {
    return !!key && this._sessionKey === key && patientSessionKey() === key;
  },
  clearMedia() {
    this._mediaTask?.abort();
    this._mediaTask = null;
    for (const path of Object.values(this.data.mediaFiles)) removeTempFile(path);
  },
  async loadEducation(reset = true) {
    const key = this.syncIdentity();
    if (!key) {
      this.setData({ loaded: true, error: '请先使用患者账号登录并确认身份。' });
      return;
    }
    if (this.data.loading || this.data.loadingMore) return;
    const skip = reset ? 0 : this.data.sourceCount;
    this.setData({ [reset ? 'loading' : 'loadingMore']: true, error: reset ? '' : this.data.error, moreError: '' });
    try {
      const result = await request(`/rehabilitation/publications/my-plans?skip=${skip}&limit=${PAGE_SIZE}`);
      if (!this.isCurrent(key)) return;
      const rows = result && Array.isArray(result.items) ? result.items : [];
      const plans = rows.map((plan) => ({
        ...plan,
        guidance_items: (Array.isArray(plan.items) ? plan.items : []).filter((item) =>
          !!(item.patient_instructions || item.description || (Array.isArray(item.execution_requirements) && item.execution_requirements.length) || item.guidance_video_url)),
        has_guidance: !!(plan.content && plan.content.patient_instructions)
          || (Array.isArray(plan.items) && plan.items.some((item) => item.patient_instructions || item.description || item.guidance_video_url
            || (Array.isArray(item.execution_requirements) && item.execution_requirements.length))),
      }));
      const visible = plans.filter((plan) => plan.has_guidance);
      const allPlans = reset ? visible : this.data.plans.concat(visible);
      const sourceCount = skip + rows.length;
      const total = Number(result && result.total) || 0;
      this.setData({ plans: allPlans, sourceCount, total, loaded: true, hasMore: sourceCount < total, error: '' });
    } catch (error) {
      if (!this.isCurrent(key)) return;
      if (reset) this.setData({ plans: [], sourceCount: 0, total: 0, loaded: true, error: error.message || '暂时无法读取康复指导。' });
      else this.setData({ moreError: error.message || '加载更多失败，请重试。' });
    } finally { if (this.isCurrent(key)) this.setData({ [reset ? 'loading' : 'loadingMore']: false }); }
  },
  async loadAssignedEducation() {
    const key = this.syncIdentity();
    if (!key || this.data.assignedLoading || this.data.savingAssignment) return;
    this.setData({ assignedLoading: true, assignedError: '' });
    try {
      const result = await request(educationPath);
      if (!this.isCurrent(key)) return;
      if (!Array.isArray(result?.materials) || !Array.isArray(result?.courses)) {
        throw new Error('宣教列表格式无效，请重试。');
      }
      this.setData({ materials: result.materials, courses: result.courses.map(withNextLesson), assignedLoaded: true });
    } catch (error) {
      if (this.isCurrent(key)) this.setData({ assignedError: error.message || '暂时无法读取宣教。' });
    } finally { if (this.isCurrent(key)) this.setData({ assignedLoading: false }); }
  },
  onFeedback(event) {
    const { id } = event.currentTarget.dataset;
    if (!this.isCurrent(this._sessionKey) || !this.data.materials.some(item => item.assignment_id === id)) return;
    this.setData({ feedbackDrafts: { ...this.data.feedbackDrafts, [id]: event.detail.value } });
  },
  async submitFeedback(event) {
    const key = this.syncIdentity();
    const { id } = event.currentTarget.dataset;
    const material = this.data.materials.find(item => item.assignment_id === id);
    if (!key || !material || this.data.savingAssignment || this.data.assignedLoading) return;
    const feedback = (this.data.feedbackDrafts[id] ?? material.feedback ?? '').trim();
    if (Array.from(feedback).length > 1000) {
      this.setData({ submissionError: '阅读反馈最多 1000 字。' });
      return;
    }
    this.setData({ savingAssignment: id, submissionError: '' });
    try {
      const result = await request(`${educationPath}/assignments/${encodeURIComponent(id)}/read`, {
        method: 'POST', data: { feedback },
      });
      if (!this.isCurrent(key)) return;
      if (result?.id !== id || result.status !== 'read') throw new Error('暂时无法确认反馈是否保存，请重试。');
      const drafts = { ...this.data.feedbackDrafts };
      if (drafts[id] === undefined || drafts[id].trim() === feedback) delete drafts[id];
      this.setData({
        materials: this.data.materials.map(item => item.assignment_id === id
          ? { ...item, status: result.status, feedback: result.feedback } : item),
        feedbackDrafts: drafts,
      });
    } catch (error) {
      if (this.isCurrent(key)) this.setData({ submissionError: error.message || '阅读反馈提交失败。' });
    } finally { if (this.isCurrent(key)) this.setData({ savingAssignment: '' }); }
  },
  selectLesson(event) {
    if (!this.isCurrent(this._sessionKey)) return;
    const { courseId, lessonId, resume } = event.currentTarget.dataset;
    const course = this.data.courses.find(item => item.assignment_id === courseId);
    if (!course?.lessons?.some(item => item.id === lessonId)) return;
    const close = !resume && this.data.openCourseId === courseId && this.data.openLessonId === lessonId;
    this.setData({ openCourseId: close ? '' : courseId, openLessonId: close ? '' : lessonId }, () => {
      if (resume && /^[a-zA-Z0-9_-]+$/.test(courseId) && /^[a-zA-Z0-9_-]+$/.test(lessonId)) {
        wx.pageScrollTo({ selector: '#lesson-' + courseId + '-' + lessonId, duration: 200 });
      }
    });
  },
  async completeLesson(event) {
    const key = this.syncIdentity();
    const { id, lessonId } = event.currentTarget.dataset;
    const course = this.data.courses.find(item => item.assignment_id === id);
    const lesson = course?.lessons?.find(item => item.id === lessonId);
    if (!key || !lesson || lesson.done || this.data.savingAssignment || this.data.assignedLoading) return;
    this.setData({ savingAssignment: lessonId, submissionError: '' });
    try {
      const result = await request(`${educationPath}/courses/assignments/${encodeURIComponent(id)}/lessons/${encodeURIComponent(lessonId)}/complete`, { method: 'POST' });
      if (!this.isCurrent(key)) return;
      if (result?.assignment_id !== id || !result.lessons?.some(item => item.id === lessonId && item.done)) {
        throw new Error('暂时无法确认课时进度，请重试。');
      }
      this.setData({ courses: this.data.courses.map(item => item.assignment_id === id ? withNextLesson(result) : item) });
    } catch (error) {
      if (this.isCurrent(key)) this.setData({ submissionError: error.message || '课时进度保存失败。' });
    } finally { if (this.isCurrent(key)) this.setData({ savingAssignment: '' }); }
  },
  async loadMedia(event) {
    const key = this.syncIdentity();
    const { id } = event.currentTarget.dataset;
    const visible = this.data.courses.some(course => course.lessons?.some(lesson => lesson.media?.some(item => item.id === id)));
    if (!key || !visible || this.data.mediaLoading || this.data.mediaFiles[id]) return;
    const token = getAccessToken();
    if (!token || typeof wx.downloadFile !== 'function') {
      this.setData({ submissionError: '当前无法加载附件，请检查登录状态和微信版本。' });
      return;
    }
    this.setData({ mediaLoading: id, submissionError: '' });
    try {
      const path = await new Promise((resolve, reject) => {
        this._mediaTask = wx.downloadFile({
          url: `${apiBaseUrl.replace(/\/+$/, '')}${educationPath}/media/${encodeURIComponent(id)}`,
          header: { Authorization: `Bearer ${token}` },
          success: result => {
            if (result.statusCode === 200 && result.tempFilePath) resolve(result.tempFilePath);
            else reject(new Error('附件加载失败，请重试。'));
          },
          fail: () => reject(new Error('附件加载失败，请重试。')),
        });
      });
      if (!this.isCurrent(key)) return removeTempFile(path);
      this.setData({ mediaFiles: { ...this.data.mediaFiles, [id]: path } });
    } catch (error) {
      if (this.isCurrent(key)) this.setData({ submissionError: error.message });
    } finally {
      if (this.isCurrent(key)) {
        this._mediaTask = null;
        this.setData({ mediaLoading: '' });
      }
    }
  },
  loadMore() { return this.loadEducation(false); },
});
