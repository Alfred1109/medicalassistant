const mealTypes = ['breakfast', 'lunch', 'dinner', 'snack', 'other'];
const mealLabels = ['早餐', '午餐', '晚餐', '加餐', '其他'];
const emptyMeal = () => ({ photo: '', food: '', type: -1, time: '', draft: null, accepted: false, error: '' });

function diary(meal) {
  if (!mealTypes[meal.type] || !meal.food.trim()) return null;
  const result = { meal_type: mealTypes[meal.type], food_and_portions: meal.food.trim() };
  if (meal.accepted && meal.draft && meal.photo && result.food_and_portions === meal.draft.food_and_portions) {
    result.estimate = meal.draft.estimate;
    result.estimate_confirmed = true;
  }
  return result;
}

function mealActions({ getSession, sameSession, sessionKey, uploadFile }) {
  return {
    editMeal(patch) {
      if (this.data.submitting || this.data.recognizing) return;
      this._pendingFeedback = null;
      this.setData({ meal: { ...this.data.meal, error: '', ...patch }, feedbackSent: false });
      this.syncLeaveReminder?.();
    },
    onMealType(e) { this.editMeal({ type: Number(e.detail.value) }); },
    onMealTime(e) { this.editMeal({ time: e.detail.value }); },
    onFood(e) { this.editMeal({ food: e.detail.value, draft: null, accepted: false }); },
    removeMealPhoto() { this.editMeal({ photo: '', draft: null, accepted: false }); },
    chooseMealPhoto() {
      const session = getSession();
      const current = this.data.meal;
      if (!session || !sameSession(session) || this._planSessionKey !== sessionKey(session)) return;
      wx.chooseMedia({ count: 1, mediaType: ['image'], sizeType: ['compressed'], sourceType: ['album', 'camera'],
        success: res => {
          if (!sameSession(session) || this.data.meal !== current) return;
          const photo = res.tempFiles?.[0];
          if (!photo?.tempFilePath || photo.size > 8 * 1024 * 1024) {
            return this.editMeal({ error: '请选取不超过 8 MB 的照片。' });
          }
          this.editMeal({ photo: photo.tempFilePath, draft: null, accepted: false });
        },
      });
    },
    async recognizeMeal() {
      const session = getSession();
      const { meal, planId, plan, feedbackItems, selectedItemIndex, recognizing, submitting } = this.data;
      const item = feedbackItems[selectedItemIndex];
      if (recognizing || submitting || !meal.photo || item?.intervention_type !== 'diet' || !session ||
          !sameSession(session) || this._planSessionKey !== sessionKey(session) || !plan || plan.completion) return;
      const job = this._mealJob = {};
      this.setData({ recognizing: true });
      const current = () => sameSession(session) && this.data.plan?.version_id === plan.version_id &&
        this._mealJob === job && this.data.meal === meal && this.data.feedbackItems[this.data.selectedItemIndex]?.item_id === item.item_id;
      try {
        const draft = await uploadFile('/rehabilitation/plans/' + encodeURIComponent(planId) + '/patient-feedback/meal-draft',
          meal.photo, 'file', undefined, { item_id: item.item_id, version_id: plan.version_id, correction: meal.food.trim() });
        if (!current()) return;
        if (!draft?.estimate || !draft.food_and_portions) throw new Error();
        this.setData({ meal: { ...meal, draft, accepted: false, error: '' } }, () => {
          if (this.data.meal.draft === draft) wx.pageScrollTo?.({ selector: '#meal-review', duration: 200 });
        });
      } catch (_) {
        if (current()) this.setData({ meal: { ...meal, draft: null, accepted: false, error: '无法估算，请换图重试或手动填写。' } });
      } finally {
        if (this._mealJob === job) this.setData({ recognizing: false });
      }
    },
    acceptMeal() {
      const draft = this.data.meal.draft;
      if (draft) this.editMeal({ food: draft.food_and_portions, accepted: true });
    },
    discardMeal() { this.editMeal({ draft: null, accepted: false }); },
  };
}
module.exports = { emptyMeal, mealActions, mealTypes, mealLabels, diary };
