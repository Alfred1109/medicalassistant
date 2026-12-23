import { useInterface } from '../../interface/InterfaceProvider';
import { formatAppDate } from '../../utils/dateTime';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Card, CardContent, CircularProgress, Container, Divider, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { useSelector } from 'react-redux';
import { Link as RouterLink, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { RootState } from '../../store';
import { rehabPublications, type DietDiaryEntry, type PatientRehabAttachment, type PatientRehabFeedback, type PatientTrainingCycle, type PublishedRehabPlan, type RehabInterventionType } from '../../services/rehabPublications';
import { patientDomainErrorCopy } from '../../services/patientErrors';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { API_BASE_URL } from '../../config/api';
import { patientQuestionnairePath, patientQuestionnaireStatus, validQuestionnaireTaskId } from '../../utils/patientSelfQuestionnaire';
import { DietDiaryDetails, DietDiaryFields } from './DietDiaryFields';
import { doseTimes, MedicationDoseDetails, MedicationDoseForm } from './MedicationDose';
import PatientTrainingGuide from './PatientTrainingGuide';
import RehabReports from './RehabReports';
import { PoseAnalysisCard } from '../../components/Rehab/PoseAnalysisCard';

import { categories, validPatientFeedback, validPatientPlan } from '../../utils/patientRehabScope';
export { validPatientFeedback, validPatientPlan } from '../../utils/patientRehabScope';

const coreCategories = new Set<RehabInterventionType>(['diet', 'exercise', 'medication', 'psychology', 'questionnaire']);
const labels: Record<string, string> = {
  days_per_week: '每周天数', sets: '组数', reps: '每组次数', repetitions: '每组次数',
  duration_minutes: '时长（分钟）', frequency: '频率', time_of_day: '时间',
  exercise_modality: '运动类型', intensity: '运动强度',
  drug_ref: '药品', dosage: '剂量', route: '给药方式', monitoring: '监测要求',
  daily_dose_times: '每日计划用药时点（北京时间）',
  meal_structure_ref: '膳食安排', energy_target: '能量目标', nutrient_targets: '营养目标',
  food_restrictions: '食物限制', modality_ref: '干预形式', session_plan: '会话安排',
  instrument_refs: '量表', duration_days: '疗程天数', sessions_total: '疗程总次数',
  phase: '进阶阶段', progression_rule: '进阶规则',
};

function newRequestId(): string {
  if (!globalThis.crypto || typeof globalThis.crypto.getRandomValues !== 'function') {
    throw new Error('当前浏览器无法安全生成提交标识，请更换浏览器后重试。');
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (Array.isArray(value)) return value.map(displayValue).filter(Boolean).join('、');
  if (typeof value === 'object') return Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => displayValue(item)).map(([key, item]) => `${labels[key] || key}：${displayValue(item)}`).join('；');
  return String(value);
}

function dateText(value?: string | null): string {
  if (!value) return '—';
  // Dates may be calendar dates; preserve those without shifting time zones.
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return formatAppDate(value, 'minute', { invalid: value, assumeUtc: true });
}

export function feedbackReference(record: PatientRehabFeedback, plan: PublishedRehabPlan): string {
  if (record.version_id === plan.version_id) {
    const item = plan.items.find(entry => entry.item_id === record.prescription_item_id);
    if (item) return `当前发布方案 · ${categories[item.intervention_type]} · ${item.name}`;
  }
  return `历史发布版本 ${record.version_id} · 处方 ${record.prescription_item_id}`;
}

type VideoState = (id: string, ready: boolean) => void;

function FeedbackFile({ planId, item, onVideo }: { planId: string; item: PatientRehabAttachment; onVideo?: VideoState }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const { label: uiLabel } = useInterface();
  const [url, setUrl] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let object = '';
    rehabPublications.feedbackMedia(planId, item.id).then(({ data }) => {
      if (controller.signal.aborted) return;
      object = URL.createObjectURL(data);
      setUrl(object);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => { controller.abort(); if (object) URL.revokeObjectURL(object); };
  }, [planId, item.id, attempt]);
  const video = item.content_type.startsWith('video/');
  const fail = () => {
    if (video) onVideo?.(item.id, false);
    setFailed(true);
  };
  if (failed) return <Stack alignItems="flex-start" sx={{ overflowWrap: 'anywhere' }}>
    <Typography role="alert" variant="body2">{item.name} {uiLabel("暂时无法打开")}</Typography>
    <Button onClick={() => { setUrl(''); setFailed(false); setAttempt(value => value + 1); }}>
      {uiLabel(video ? '重试加载视频' : '重试加载图片')}
    </Button>
  </Stack>;
  if (!url) return <Typography role="status" variant="body2" color="text.secondary">{uiLabel('正在加载附件…')}</Typography>;
  if (video) return <video src={url} controls aria-label={item.name} preload="auto"
    onLoadedData={() => onVideo?.(item.id, true)} onError={fail} style={{ maxWidth: '100%', maxHeight: 280 }} />;
  return <img src={url} alt={item.name} onError={fail} style={{ maxWidth: '100%', maxHeight: 240, objectFit: 'contain' }} />;
}

export function FeedbackAttachments({ planId, items, onVideo }: { planId: string; items?: PatientRehabAttachment[]; onVideo?: VideoState }) {
  if (!items?.length) return null;
  return <Stack spacing={1}>{items.map(item => <FeedbackFile key={planId + item.id} onVideo={onVideo} planId={planId} item={item} />)}</Stack>;
}

function FeedbackForm({ plan, itemId, isExercise, onSaved, onUnavailable }: { plan: PublishedRehabPlan; itemId: string; isExercise: boolean; onSaved: () => void; onUnavailable: () => void }) {
  const { label: uiLabel, text } = useInterface();
  const isDiet = plan.items.some(item => item.item_id === itemId && item.intervention_type === 'diet');
  const [mealType, setMealType] = useState<DietDiaryEntry['meal_type'] | ''>('');
  const [foods, setFoods] = useState('');
  const [status, setStatus] = useState<PatientRehabFeedback['execution_status'] | ''>('');
  const [feelings, setFeelings] = useState('');
  const [when, setWhen] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const attempt = useRef<string | null>(null);
  const uploaded = useRef<{ key: string; id: string }[]>([]);
  const changed = () => {
    if (isDiet && attempt.current) uploaded.current = [];
    attempt.current = null; setMessage(''); setError('');
  };
  const submit = async () => {
    const diary = isDiet && mealType && foods.trim() ? { meal_type: mealType, food_and_portions: foods.trim() } : undefined;
    if (!status || (isDiet ? !diary : !feelings.trim()) || !when || Number.isNaN(new Date(when).getTime())) {
      setError(isDiet ? text('请填写餐次、用餐时间、食物及份量，并选择饮食安排执行情况。', 'Enter the meal, meal time, foods and portions, and how the plan was followed.')
        : uiLabel("请选择执行情况，填写感受和执行时间。"));
      return;
    }
    if (files.length > 4) { setError(uiLabel("每次最多上传 4 个图片或视频。")); return; }
    if (isExercise && status !== 'not_done' && !files.some(file => ['video/mp4', 'video/webm', 'video/quicktime'].includes(file.type) || /\.(mp4|webm|mov)$/i.test(file.name))) {
      setError(uiLabel("请上传训练视频，供医护核验。")); return;
    }
    try { if (!attempt.current) attempt.current = newRequestId(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '无法安全创建提交，请更换浏览器。'); return; }
    setPending(true); setError(''); setMessage('');
    try {
      const mediaIds: string[] = [];
      for (const file of files) {
        const key = `${file.name}:${file.size}:${file.lastModified}`;
        const existing = uploaded.current.find(item => item.key === key);
        if (existing) { mediaIds.push(existing.id); continue; }
        const { data } = await rehabPublications.uploadFeedbackMedia(plan.id, file);
        if (!data?.id) throw new Error('附件没有保存成功');
        uploaded.current.push({ key, id: data.id });
        mediaIds.push(data.id);
      }
      await rehabPublications.submitFeedback(plan.id, { event_id: attempt.current, version_id: plan.version_id,
        prescription_item_id: itemId, execution_status: status, feelings: feelings.trim(),
        performed_at: new Date(when).toISOString(), media_ids: mediaIds, ...(diary ? { diet_log: diary } : {}) });
      setMessage(isDiet ? text('饮食记录已提交，医护可以查看。', 'Your care team can now see your meal entry.') : uiLabel("反馈已提交，医护可以查看。"));
      setFeelings(''); setWhen(''); setStatus(''); setFiles([]); setMealType(''); setFoods('');
      uploaded.current = []; attempt.current = null; onSaved();
    } catch (failure) {
      const code = (failure as { response?: { status?: number } })?.response?.status;
      if (code === 403 || code === 404) { onUnavailable(); return; }
      setError(code === 409 ? uiLabel("方案已更新或本次提交发生冲突，请刷新方案后重新确认再提交。") :
        code === 422 ? uiLabel("反馈内容或执行时间不符合要求，请检查后重试。") : uiLabel("反馈提交失败，请检查网络后重试。"));
    } finally { setPending(false); }
  };
  return <Stack spacing={1.5} sx={{ mt: 2 }}>
    <Typography variant="subtitle2">{isDiet ? text('记录一餐', 'Log a meal') : uiLabel("填写执行情况和感受")}</Typography>
    {isDiet && <DietDiaryFields mealType={mealType} food={foods} disabled={pending}
      onMealType={value => { changed(); setMealType(value); }} onFood={value => { changed(); setFoods(value); }} />}
    <TextField select label={isDiet ? text('饮食安排执行情况', 'Following your diet plan') : uiLabel("执行情况")} size="small" value={status} disabled={pending} onChange={event => { changed(); setStatus(event.target.value as PatientRehabFeedback['execution_status']); }}>
      <MenuItem value="completed">{uiLabel("已执行")}</MenuItem><MenuItem value="partial">{uiLabel("部分执行")}</MenuItem><MenuItem value="not_done">{uiLabel("未执行")}</MenuItem>
    </TextField>
    <TextField label={isDiet ? text('用餐时间', 'Meal time') : uiLabel("执行时间")} type="datetime-local" size="small" value={when} disabled={pending} onChange={event => { changed(); setWhen(event.target.value); }} InputLabelProps={{ shrink: true }} />
    <TextField label={isDiet ? text('感受或备注（选填）', 'How you felt or notes (optional)') : uiLabel("您的感受或遇到的问题")} multiline minRows={2} value={feelings} disabled={pending} inputProps={{ maxLength: 2000 }} onChange={event => { changed(); setFeelings(event.target.value); }} />
    {isExercise && <Typography variant="body2" color="text.secondary">{uiLabel("已执行或部分执行时，请上传训练视频供医护核验；未执行可不上传。")}</Typography>}
    <Button component="label" disabled={pending}>{isDiet ? text('上传餐食照片（选填）', 'Add meal photos (optional)') : uiLabel("上传图片或视频")}{' '}
      <input hidden type="file" accept={isDiet ? 'image/jpeg,image/png,image/webp' : 'image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime,.mov'} multiple onChange={event => {
        changed();
        const selected = Array.from(event.target.files || []);
        event.target.value = '';
        if (isDiet && (selected.length > 4 || selected.some(file => !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024))) {
          setError(text('最多选择 4 张 JPG、PNG 或 WebP 照片，每张不超过 8 MB。', 'Select up to four JPG, PNG or WebP photos of up to 8 MB each.'));
          return;
        }
        setFiles(selected.slice(0, 4));
      }} />
    </Button>
    {files.map(file => <Typography key={`${file.name}:${file.size}:${file.lastModified}`} variant="body2">{file.name}</Typography>)}
    {error && <Alert severity="error">{error}</Alert>}{message && <Alert severity="success">{message}</Alert>}
    <Box><Button variant="outlined" disabled={pending} onClick={submit}>{isDiet ? text('提交饮食记录', 'Submit meal entry') : uiLabel("提交反馈")}</Button></Box>
  </Stack>;
}

function QuestionnairePlanItem({ item }: { item: PublishedRehabPlan['items'][number] }) {
  const { label: uiLabel } = useInterface();
  const taskId = item.questionnaire_task_id || '';
  const phase = item.questionnaire_phase === 'before_training' ? '训练前填写'
    : item.questionnaire_phase === 'after_training' ? '训练后填写' : '独立问卷';
  const status = item.questionnaire_status || '';
  return <Paper variant="outlined" sx={{ p: 2 }}>
    <Typography fontWeight="medium">{item.name}</Typography>
    {item.description && <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.description}</Typography>}
    <Typography variant="body2">{phase} · {patientQuestionnaireStatus[status] || (status === 'unavailable' ? uiLabel("任务暂不可用") : uiLabel("状态待确认"))}</Typography>
    {status !== 'unavailable' && validQuestionnaireTaskId(taskId) &&
      <Button component={RouterLink} to={`${patientQuestionnairePath}/${taskId.toLowerCase()}`}>{uiLabel("打开问卷")}</Button>}
  </Paper>;
}

function SupplementForm({ planId, feedbackId, onSaved }: { planId: string; feedbackId: string; onSaved: () => void }) {
  const { label: uiLabel } = useInterface();
  const [note, setNote] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef<string | null>(null);
  const uploaded = useRef<{ file: File; id: string } | null>(null);
  const submit = async () => {
    if (!note.trim() || !file || (!['video/mp4', 'video/webm', 'video/quicktime'].includes(file.type) && !/\.(mp4|webm|mov)$/i.test(file.name))) {
      setError(uiLabel("请填写补充说明并上传训练视频。")); return;
    }
    setPending(true); setError('');
    try {
      if (!attempt.current) attempt.current = newRequestId();
      if (uploaded.current?.file !== file) {
        const { data } = await rehabPublications.uploadFeedbackMedia(planId, file);
        if (!data?.id) throw new Error('视频上传失败');
        uploaded.current = { file, id: data.id };
      }
      await rehabPublications.supplement(planId, feedbackId, { event_id: attempt.current, note: note.trim(), media_ids: [uploaded.current.id] });
      setNote(''); setFile(null); attempt.current = null; uploaded.current = null; onSaved();
    } catch { setError(uiLabel("补充提交失败，请刷新反馈或重试。")); }
    finally { setPending(false); }
  };
  return <Stack spacing={1} sx={{ mt: 1 }}>
    <TextField label={uiLabel("补充说明")} value={note} disabled={pending} multiline onChange={event => { setNote(event.target.value); attempt.current = null; }} />
    <Button component="label" disabled={pending}>{uiLabel("选择补充训练视频")}{' '}<input hidden type="file" accept="video/mp4,video/webm" onChange={event => { setFile(event.target.files?.[0] || null); attempt.current = null; event.target.value = ''; }} />
    </Button>
    {file && <Typography variant="body2">{file.name}</Typography>}
    {error && <Alert severity="error">{error}</Alert>}
    <Box><Button disabled={pending} onClick={submit}>{uiLabel("提交补充，等待医护重新核验")}</Button></Box>
  </Stack>;
}

function PlanSummary({ plan, onFeedbackSaved, onUnavailable }: { plan: PublishedRehabPlan; onFeedbackSaved: () => void; onUnavailable: () => void }) {
  const { label: uiLabel } = useInterface();
  return <Stack spacing={2}>
    <Typography component="h1" variant="h5">{plan.content.name || uiLabel("康复方案")}</Typography>
    {plan.completion && <Alert severity="success">
      {uiLabel('本阶段康复已完成')} · {dateText(plan.completion.completed_at)}
      <Typography sx={{ whiteSpace: 'pre-wrap' }}>{plan.completion.note}</Typography>
    </Alert>}
    <Typography variant="body2" color="text.secondary">{uiLabel("医护确认发布时间：")}{dateText(plan.published_at)}</Typography>
    <Typography>{uiLabel("目标：")}{plan.content.goal || uiLabel("未填写")}</Typography>
    {plan.content.description && <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{uiLabel("方案说明：")}{plan.content.description}</Typography>}
    <Typography>{uiLabel("起止时间：")}{dateText(plan.content.start_date)} – {dateText(plan.content.end_date)}</Typography>
    {plan.content.patient_instructions && <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{uiLabel("注意事项：")}{plan.content.patient_instructions}</Typography>}
    <ExerciseIndex plan={plan} />
    {(Object.keys(categories) as RehabInterventionType[]).map(type => {
      const items = plan.items.filter(item => item.intervention_type === type);
      if (items.length === 0 && !coreCategories.has(type)) return null;
      return <Box key={type} id={type === 'exercise' && items.length > 0 ? 'patient-feedback' : undefined}
        tabIndex={type === 'exercise' ? -1 : undefined} sx={{ scrollMarginTop: 96 }}><Divider sx={{ mb: 2 }} /><Typography variant="h6" gutterBottom>{uiLabel(categories[type])}</Typography>
        {items.length === 0 ? <Typography color="text.secondary">{uiLabel("医护尚未配置")}</Typography> :
          <Stack spacing={1.5}>{items.map(item => {
            if (item.intervention_type === 'questionnaire') return <QuestionnairePlanItem key={item.item_id} item={item} />;
            const guidance = item.guidance_video_url || '';
            const videoUrl = /^https?:\/\/\S+$/i.test(guidance) ? guidance
              : /^\/api\/rehabilitation\/exercises\/media\/[a-f\d]{32}\.(mp4|webm)$/i.test(guidance)
                ? API_BASE_URL + guidance.slice('/api'.length) : undefined;
            const imageUrls = (item.guidance_image_urls || []).map(raw => {
              const value = (raw || '').trim();
              if (/^https?:\/\/\S+$/i.test(value)) return value;
              if (/^\/api\/rehabilitation\/exercises\/media\/[a-f\d]{32}\.(jpg|jpeg|png|webp)$/i.test(value)) {
                return API_BASE_URL + value.slice('/api'.length);
              }
              return '';
            }).filter(Boolean);
            const versionedItem = `${plan.version_id}:${item.item_id}`;
            const isExercise = item.intervention_type === 'exercise';
            const times = doseTimes(item.medication_fields?.daily_dose_times);
            const feedback = plan.completion ? undefined : times.length > 0
              ? <MedicationDoseForm key={versionedItem} plan={plan} itemId={item.item_id} times={times} newRequestId={newRequestId}
                  onSaved={onFeedbackSaved} onUnavailable={onUnavailable} />
              : <FeedbackForm key={versionedItem} plan={plan} itemId={item.item_id}
                  isExercise={isExercise} onSaved={onFeedbackSaved} onUnavailable={onUnavailable} />;
            const arrangement = ([['安排', item.schedule], ['疗程', item.course], ['执行要求', item.execution_requirements], ['饮食内容', item.diet_fields], ['用药内容', item.medication_fields], ['心理内容', item.psychology_fields], ['医护提示', item.patient_instructions], ['注意事项', item.contraindications]] as const).map(([label, value]) => {
              const formatted = displayValue(value);
              if (!formatted) return null;
              return <Typography key={label} variant="body2" sx={{ overflowWrap: 'anywhere' }}>{uiLabel(label)} · {formatted}</Typography>;
            });
            return <Paper variant="outlined" sx={{ p: 2, scrollMarginTop:96, overflowWrap:'anywhere' }} key={item.item_id}
              id={isExercise ? exerciseAnchorId(plan, item.item_id) : undefined} tabIndex={isExercise ? -1 : undefined}>
              <Typography fontWeight="medium">{item.name}</Typography>
              {item.description && <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.description}</Typography>}
              {isExercise ? <Box sx={{ mt: 1 }}><PatientTrainingGuide key={versionedItem} arrangement={arrangement}
                videoUrl={videoUrl} imageUrls={imageUrls} feedback={feedback} /></Box> : <>
                {imageUrls.length > 0 && <Box sx={{ my: 1 }}>
                  <Typography variant="body2" gutterBottom>{uiLabel("本项指导图片")}</Typography>
                  <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                    {imageUrls.map((imgUrl, idx) => (
                      <img key={`${imgUrl}-${idx}`} src={imgUrl} alt={uiLabel(`指导图片 ${idx + 1}`)}
                        style={{ maxWidth: '100%', maxHeight: 280, borderRadius: 8, objectFit: 'contain' }} />
                    ))}
                  </Stack>
                </Box>}
                {videoUrl && <Box><Typography variant="body2">{uiLabel("本项指导动作")}</Typography>
                  <video src={videoUrl} controls style={{ width: '100%', maxHeight: 320 }} /></Box>}
                {item.intervention_type === 'monitoring' && (
                  <Stack direction="row" spacing={1} flexWrap="wrap" sx={{ my: 1 }}>
                    <Button size="small" variant="outlined" component={RouterLink} to="/app/patient/daily-records">{uiLabel('去日常记录')}</Button>
                    <Button size="small" variant="outlined" component={RouterLink} to="/app/patient/devices">{uiLabel('设备采集')}</Button>
                  </Stack>
                )}
                {item.intervention_type === 'education' && (
                  <Box sx={{ my: 1 }}>
                    <Button size="small" variant="outlined" component={RouterLink} to="/app/patient/education">{uiLabel('前往健康课堂')}</Button>
                  </Box>
                )}
                {arrangement}
                {feedback}
              </>}
            </Paper>;
          })}</Stack>}
      </Box>;
    })}
  </Stack>;
}

function PatientCycles({ planId }: { planId: string }) {
  const { label: uiLabel } = useInterface();
  const [cycles, setCycles] = useState<PatientTrainingCycle[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    rehabPublications.trainingCycles(planId, controller.signal).then(({ data }) => {
      if (!Array.isArray(data.items)) throw new Error('invalid cycles');
      if (!controller.signal.aborted) setCycles(data.items);
    }).catch(() => { if (!controller.signal.aborted) setError(uiLabel("暂时无法读取训练周期。")); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [planId, uiLabel]);
  return <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 } }}><Stack spacing={1}>
    <Typography variant="h6">{uiLabel("训练周期与验收")}</Typography>
    {error && <Alert severity="error">{error}</Alert>}
    {loading && <CircularProgress size={20} aria-label={uiLabel("正在加载训练周期")} />}
    {!loading && !error && cycles.length === 0 && <Typography color="text.secondary">{uiLabel("医护尚未设置训练周期。")}</Typography>}
    {cycles.map(cycle => <Box key={cycle.id}><Typography>{cycle.title} · {cycle.start_date} – {cycle.end_date}</Typography>
      <Typography variant="body2">{cycle.status === 'accepted' ? uiLabel("医护已完成周期验收") : uiLabel("周期尚未验收")}{cycle.acceptance?.accepted_at ? ` · ${dateText(cycle.acceptance.accepted_at)}` : ''}</Typography>
      {cycle.acceptance?.note && <Typography variant="body2">{uiLabel("医护验收意见：")}{cycle.acceptance.note}</Typography>}</Box>)}
  </Stack></Paper>;
}

function FeedbackReview({ record }: { record: PatientRehabFeedback }) {
  const { label } = useInterface();
  const review = record.clinical_review;
  if (record.intervention_type !== 'exercise' || record.execution_status === 'not_done' || !review) return null;
  return <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
    {label('医护核验：')}{label(review.status === 'verified' ? '通过' :
      review.status === 'return_for_supplement' ? '退回补充' : '待核验')}
    {review.note && ' · ' + review.note}
  </Typography>;
}

function PatientProgressSummary({ plan, accountId }: { plan: PublishedRehabPlan; accountId: string }) {
  const { label: uiLabel } = useInterface();
  const location = useLocation();
  const load = useCallback(async (signal: AbortSignal) => {
    const { data } = await rehabPublications.feedback(plan.id, 0, 5, signal);
    if (!Array.isArray(data.items) || !data.items.every(row => validPatientFeedback(row, plan.id, accountId))
      || !Number.isSafeInteger(data.total) || data.total < data.items.length) throw new Error('invalid feedback page');
    return data;
  }, [plan.id, accountId]);
  const { data, loading, error, reload } = useAsyncResource(load);
  return <Stack spacing={1.5}>
    <RehabReports context={{ planId: plan.id, role: 'patient' }} />
    <PatientCycles planId={plan.id} />
    <Paper variant="outlined" sx={{ p: 2 }}><Stack spacing={1}>
      <Typography variant="h6">{uiLabel("最近反馈")}{data ? `（共 ${data.total} 条）` : ''}</Typography>
      {loading && <CircularProgress size={20} aria-label={uiLabel("正在加载反馈")} />}
      {!!error && <Alert severity="error" action={<Button onClick={reload}>{uiLabel("重试")}</Button>}>
        {patientDomainErrorCopy(error) ?? uiLabel("暂时无法读取训练反馈。")}
      </Alert>}
      {data?.items.length === 0 && <Typography color="text.secondary">{uiLabel("暂无执行反馈。")}</Typography>}
      {data?.items.map(row => <Box key={row.id} sx={{ overflowWrap: "anywhere" }}>
        <Typography variant="body2" color="text.secondary">{feedbackReference(row, plan)} · {dateText(row.performed_at)}</Typography>
        <DietDiaryDetails meal={row.diet_log} />
        <MedicationDoseDetails dose={row.medication_log} />
        {row.feelings && <Typography variant="body2">{row.feelings}</Typography>}
        <FeedbackReview record={row} />
        {row.clinical_review?.status === 'return_for_supplement' && <Button component={RouterLink}
          to={'/app/rehab-plans/' + plan.id + '#feedback-' + row.id}
          state={{ returnTo: location.pathname + location.search, returnPlan: plan.id }}>
          {uiLabel('去补交')}
        </Button>}
      </Box>)}
    </Stack></Paper>
  </Stack>;
}

export function PatientPlanList({ progress = false }: { progress?: boolean }) {
  const actor = useSelector((state: RootState) => state.auth.user);
  return <PatientPlanListForActor key={`${actor?.id}:${actor?.role}:${progress}`} progress={progress} accountId={actor?.id || ''} />;
}

function PatientPlanListForActor({ progress, accountId }: { progress: boolean; accountId: string }) {
  const { label: uiLabel } = useInterface();
  const navigate = useNavigate();
  const [items, setItems] = useState<PublishedRehabPlan[]>([]);
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedPage = Number(searchParams.get('page'));
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 1 && requestedPage <= 501 ? requestedPage - 1 : 0;
  const expandedPlan = progress ? searchParams.get('expanded') || '' : '';
  const setPage = useCallback((nextPage: number) => setSearchParams(previous => {
    const next = new URLSearchParams(previous);
    if (nextPage === 0) next.delete('page');
    else next.set('page', String(nextPage + 1));
    next.delete('expanded');
    return next;
  }, { replace: true }), [setSearchParams]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const limit = 20;
  useEffect(() => {
    const controller = new AbortController();
    setItems([]); setTotal(0); setError(''); setLoading(true);
    rehabPublications.myPlans(page * limit, limit, controller.signal).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!data || !Array.isArray(data.items) || !data.items.every(item => validPatientPlan(item)) || !Number.isSafeInteger(data.total) || data.total < data.items.length
          || data.skip !== page * limit || data.limit !== limit || data.items.length > limit) throw new Error('方案列表格式异常');
      const lastPage = Math.max(0, Math.ceil(data.total / limit) - 1);
      if (page > lastPage) { setPage(lastPage); return; }
      setItems(data.items); setTotal(data.total);
    }).catch(error => { if (!controller.signal.aborted) setError(patientDomainErrorCopy(error) ?? uiLabel("无法加载康复方案，请重试。")); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [page, reload, setPage, uiLabel]);
  useEffect(() => {
    const returnPlan = (location.state as { returnPlan?: unknown } | null)?.returnPlan;
    if (loading || typeof returnPlan !== 'string' || !items.some(item => item.id === returnPlan)) return;
    document.getElementById('plan-card-' + returnPlan)?.focus();
  }, [items, loading, location.state]);

  return <Container maxWidth="md"><Stack spacing={2}>
    <Typography component="h1" variant="h4">{progress ? uiLabel("康复进度报告") : uiLabel("我的康复方案")}</Typography>
    <Typography color="text.secondary">{progress ? uiLabel("按方案查看本人执行反馈、训练周期和医护验收记录。") : uiLabel("这里只展示医护确认发布的方案。方案调整后，发布的新版本会显示在这里。")}</Typography>
    {loading && <CircularProgress size={24} aria-label={uiLabel("正在加载方案")} />}
    {error && <Alert severity="error" action={<Button onClick={() => setReload(value => value + 1)}>{uiLabel("重试")}</Button>}>{error}</Alert>}
    {!loading && !error && items.length === 0 && <Alert severity="info">{uiLabel("暂无医护发布的康复方案。")}</Alert>}
    {items.map(plan => <Card variant="outlined" key={plan.id} id={'plan-card-' + plan.id} tabIndex={-1} sx={{ scrollMarginTop: 96 }}><CardContent><Stack spacing={1}>
      <Typography variant="h6">{plan.content.name || uiLabel("康复方案")}</Typography>
      <Typography variant="body2" color="text.secondary">{uiLabel("发布时间：")}{dateText(plan.published_at)}</Typography>
      <Typography>{uiLabel("目标：")}{plan.content.goal || uiLabel("未填写")}</Typography>
      <Box>{progress && <Button onClick={() => setSearchParams(previous => {
          const next = new URLSearchParams(previous);
          if (expandedPlan === plan.id) next.delete('expanded');
          else next.set('expanded', plan.id);
          return next;
        }, { replace: true })}
        aria-expanded={expandedPlan === plan.id}>{expandedPlan === plan.id ? uiLabel("收起进度") : uiLabel("查看进度")}</Button>}
        <Button onClick={() => navigate(`/app/rehab-plans/${plan.id}`, { state: { returnTo: location.pathname + location.search, returnPlan: plan.id } })}>{progress ? uiLabel("查看方案和全部反馈") : uiLabel("查看方案")}</Button></Box>
      {progress && expandedPlan === plan.id && <PatientProgressSummary key={plan.id} plan={plan} accountId={accountId} />}
    </Stack></CardContent></Card>)}
    {total > limit && <Stack direction="row" spacing={2} alignItems="center"><Button disabled={loading || page === 0} onClick={() => setPage(page - 1)}>{uiLabel("上一页")}</Button><Typography>第 {page + 1} 页，共 {total} 项</Typography><Button disabled={loading || (page + 1) * limit >= total} onClick={() => setPage(page + 1)}>{uiLabel("下一页")}</Button></Stack>}
  </Stack></Container>;
}

export function PatientPlanDetail() {
  const actor = useSelector((state: RootState) => state.auth.user);
  const { id } = useParams<{ id: string }>();
  return <PatientPlanDetailForActor key={`${actor?.id}:${actor?.role}:${id}`} id={id} accountId={actor?.id || ''} />;
}

function PatientPlanDetailForActor({ id, accountId }: { id?: string; accountId: string }) {
  const { label: uiLabel } = useInterface();
  const navigate = useNavigate();
  const location = useLocation();
  const state = location.state as { returnTo?: unknown; returnPlan?: unknown } | null;
  const destination = typeof state?.returnTo === 'string' &&
      /^\/app\/(?:patient\/(?:main-dashboard|todos|statistics)|rehab-plans|rehab-progress)(?:\?(?:page=[1-9]\d*(?:&expanded=[a-f\d]{24})?|expanded=[a-f\d]{24}(?:&page=[1-9]\d*)?))?$/i.test(state.returnTo)
    ? state.returnTo : '/app/rehab-plans';
  const lastFocused = useRef('');
  const [plan, setPlan] = useState<PublishedRehabPlan | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [historyReload, setHistoryReload] = useState(0);
  const [history, setHistory] = useState<PatientRehabFeedback[]>([]);
  const [historyError, setHistoryError] = useState('');
  const [historyPage, setHistoryPage] = useState(0);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [outstandingFeedback, setOutstandingFeedback] = useState<PatientRehabFeedback[]>([]);
  const [outstandingError, setOutstandingError] = useState(false);
  const [resolvedTarget, setResolvedTarget] = useState('');
  const targetFeedbackId = /^#feedback-([a-f\d]{24})$/i.exec(location.hash)?.[1];
  const publishedPlanId = plan?.id;
  useEffect(() => {
    if (!publishedPlanId) return;
    const controller = new AbortController();
    setOutstandingError(false);
    setResolvedTarget('');
    const requests = [
      rehabPublications.feedback(publishedPlanId, 0, 20, controller.signal, { review_status: 'return_for_supplement' }),
      ...(targetFeedbackId ? [rehabPublications.feedback(publishedPlanId, 0, 1, controller.signal, { feedback_id: targetFeedbackId })] : []),
    ];
    Promise.allSettled(requests).then(results => {
      if (controller.signal.aborted) return;
      const rows = new Map<string, PatientRehabFeedback>();
      for (const result of results) {
        if (result.status !== 'fulfilled' || !Array.isArray(result.value?.data?.items)) {
          setOutstandingError(true);
          continue;
        }
        for (const row of result.value.data.items) {
          if (validPatientFeedback(row, publishedPlanId, accountId) && row.clinical_review?.status === 'return_for_supplement') {
            rows.set(row.id, row);
          }
        }
      }
      setOutstandingFeedback([...rows.values()]);
      if (targetFeedbackId && results[1]?.status === 'fulfilled' &&
          Array.isArray(results[1].value?.data?.items) && !rows.has(targetFeedbackId)) {
        setResolvedTarget(targetFeedbackId);
      }
    });
    return () => controller.abort();
  }, [publishedPlanId, targetFeedbackId, accountId, historyReload]);
  useEffect(() => {
    const controller = new AbortController();
    setPlan(null); setError(''); setLoading(true);
    if (!id || !/^[a-f\d]{24}$/i.test(id)) { setError(uiLabel("方案不存在。")); setLoading(false); return () => controller.abort(); }
    rehabPublications.myPlan(id, controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) {
        if (!validPatientPlan(data, id)) throw new Error('方案内容格式异常');
        setPlan(data);
      }
    }).catch(error => {
      if (!controller.signal.aborted) setError(error?.response?.status === 403 ? uiLabel("您无权查看该方案。") : error?.response?.status === 404 ? uiLabel("该方案不存在或已撤回。") : uiLabel("无法加载康复方案，请重试。"));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [id, reload, uiLabel]);
  useEffect(() => {
    const controller = new AbortController();
    setHistory([]); setHistoryTotal(0); setHistoryError('');
    if (!plan) return () => controller.abort();
    setHistoryLoading(true);
    rehabPublications.feedback(plan.id, historyPage * 20, 20, controller.signal).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!Array.isArray(data.items) || !data.items.every(record => validPatientFeedback(record, plan.id, accountId))
          || !Number.isSafeInteger(data.total) || data.total < data.items.length || data.items.length > 20) throw new Error('invalid feedback page');
      const last = Math.max(0, Math.ceil(data.total / 20) - 1);
      if (historyPage > last) { setHistoryPage(last); return; }
      setHistory(data.items); setHistoryTotal(data.total);
    }).catch(() => { if (!controller.signal.aborted) setHistoryError(uiLabel("暂时无法读取已提交反馈。")); })
      .finally(() => { if (!controller.signal.aborted) setHistoryLoading(false); });
    return () => controller.abort();
  }, [plan, historyReload, historyPage, accountId, uiLabel]);
  useEffect(() => {
    const anchor = location.hash.slice(1);
    if (!plan || !anchor || lastFocused.current === location.key) return;
    const exerciseAnchor = plan.items.some(item =>
      item.intervention_type === 'exercise' && exerciseAnchorId(plan, item.item_id) === anchor);
    if (!exerciseAnchor && anchor !== 'patient-feedback' && anchor !== 'execution-history' &&
      ![...outstandingFeedback, ...history].some(row => 'feedback-' + row.id === anchor)) return;
    const target = document.getElementById(anchor);
    if (target) {
      lastFocused.current = location.key;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start' });
    }
  }, [plan, history, outstandingFeedback, location.hash, location.key]);
  const exercises = plan?.items.filter(item => item.intervention_type === 'exercise') ?? [];
  return <Container maxWidth="md"><Stack spacing={2}>
    <Stack direction="row" flexWrap="wrap" useFlexGap spacing={1}><Button onClick={() => navigate(destination, { state: { returnPlan: state?.returnPlan } })}>
      {uiLabel(destination.startsWith('/app/patient/main-dashboard') ? "返回首页" : destination.startsWith('/app/patient/statistics') ? "返回我的康复数据" : destination === '/app/patient/todos' ? "返回待办" : destination.startsWith('/app/rehab-progress') ? "返回康复进度" : "返回我的方案")}
    </Button>{plan && <Button component={RouterLink} to={'/app/patient/assistant?version=' + plan.version_id}>{uiLabel("就此方案提问")}</Button>}<Button disabled={loading} onClick={() => setReload(value => value + 1)}>{uiLabel("刷新方案")}</Button></Stack>
    {loading && <CircularProgress size={24} aria-label={uiLabel("正在加载方案")} />}
    {error && <Alert severity="error" action={<Button onClick={() => setReload(value => value + 1)}>{uiLabel("重试")}</Button>}>{error}</Alert>}
    {plan && outstandingError && <Alert severity="warning" action={<Button onClick={() => setHistoryReload(value => value + 1)}>{uiLabel("重试")}</Button>}>
      {uiLabel("部分待补交的训练反馈暂时无法读取。")}
    </Alert>}
    {plan && targetFeedbackId && resolvedTarget === targetFeedbackId && <Alert severity="info">
      {uiLabel("这条反馈当前没有待补交事项。")}
    </Alert>}
    {plan && outstandingFeedback.length > 0 && <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 }, borderColor: 'warning.main' }}>
      <Stack spacing={2}>
        <Typography component="h2" variant="h6">{uiLabel("待补充的训练反馈")}</Typography>
        {outstandingFeedback.map(record => <Box key={record.id} id={'feedback-' + record.id} tabIndex={-1} sx={{ scrollMarginTop: 96 }}>
          <Typography fontWeight={600}>{feedbackReference(record, plan)} · {dateText(record.performed_at)}</Typography>
          {record.clinical_review?.note && <Typography variant="body2">{record.clinical_review.note}</Typography>}
          <SupplementForm planId={plan.id} feedbackId={record.id} onSaved={() => setHistoryReload(value => value + 1)} />
        </Box>)}
      </Stack>
    </Paper>}
    {plan && <Box component="nav" aria-label={uiLabel('方案导航')}>
      <Stack direction="row" flexWrap="wrap" useFlexGap spacing={1}>
        {!plan.completion && exercises.length > 0 && <Button component={RouterLink} to="#patient-feedback" state={state} variant="contained">
          {uiLabel("记录训练")}
        </Button>}
        <Button component={RouterLink} to="#execution-history" state={state} variant="outlined">{uiLabel('查看我的反馈')}</Button>
      </Stack>
    </Box>}
    {plan && <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 } }}><PlanSummary plan={plan}
      onFeedbackSaved={() => { setHistoryPage(0); setHistoryReload(value => value + 1); }}
      onUnavailable={() => { setPlan(null); setHistory([]); setError(uiLabel("当前无权查看该方案或方案已撤回，请刷新确认。")); }} /></Paper>}
    {plan && <PatientCycles planId={plan.id} />}
    {plan && <Paper id="execution-history" tabIndex={-1} variant="outlined" sx={{ scrollMarginTop:96, p: { xs: 2, sm: 3 } }}><Stack spacing={1}><Typography variant="h6">{uiLabel("我的反馈")}</Typography>
      {historyError && <Alert severity="error">{historyError}</Alert>}
      {historyLoading && <CircularProgress size={20} aria-label={uiLabel("正在加载反馈")} />}
      {!historyLoading && !historyError && history.length === 0 && <Typography color="text.secondary">{uiLabel("暂无反馈记录。")}</Typography>}
      {history.map(record => <Box key={record.id} id={record.clinical_review?.status === 'return_for_supplement' ? undefined : 'feedback-' + record.id} tabIndex={-1} sx={{ scrollMarginTop: 96 }}>
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{feedbackReference(record, plan)}</Typography>
        {!record.medication_log && <Typography variant="body2">{dateText(record.performed_at)} · {record.execution_status === 'completed' ? uiLabel("已执行") : record.execution_status === 'partial' ? uiLabel("部分执行") : uiLabel("未执行")}</Typography>}
        <DietDiaryDetails meal={record.diet_log} />
        <MedicationDoseDetails dose={record.medication_log} />
        {record.feelings && <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{record.feelings}</Typography>}
        <FeedbackAttachments planId={plan.id} items={record.attachments} />
        {record.intervention_type === 'exercise' && record.execution_status !== 'not_done' && (record.attachments || []).some(item => item.content_type.startsWith('video/')) && (
          <PoseAnalysisCard planId={plan.id} feedbackId={record.id} compact />
        )}
        <FeedbackReview record={record} />
        {record.supplements?.map(supplement => <Box key={supplement.id} sx={{ mt: 1 }}><Typography variant="body2">{uiLabel("补充于")}{' '}{dateText(supplement.submitted_at)}：{supplement.note}</Typography><FeedbackAttachments planId={plan.id} items={supplement.attachments} /></Box>)}
        {record.clinical_review?.status === 'return_for_supplement' && <Button component={RouterLink}
          to={'#feedback-' + record.id} state={state}>{uiLabel("去补交")}</Button>}
      </Box>)}
      {historyTotal > 20 && <Stack direction="row" alignItems="center" spacing={1}><Button disabled={historyLoading || historyPage === 0} onClick={() => setHistoryPage(value => value - 1)}>{uiLabel("上一页")}</Button><Typography variant="body2">第 {historyPage + 1} 页，共 {historyTotal} 条</Typography><Button disabled={historyLoading || (historyPage + 1) * 20 >= historyTotal} onClick={() => setHistoryPage(value => value + 1)}>{uiLabel("下一页")}</Button></Stack>}
    </Stack></Paper>}
  </Stack></Container>;
}

function exerciseAnchorId(plan: PublishedRehabPlan, itemId: string) {
  return 'exercise-' + encodeURIComponent(plan.version_id) + '-' + encodeURIComponent(itemId);
}

function ExerciseIndex({plan}: {plan: PublishedRehabPlan}) {
  const { text } = useInterface();
  const location = useLocation();
  const exercises = plan.items.filter(item => item.intervention_type === 'exercise');
  if (!exercises.length) return null;
  return <Box component="nav" aria-label={text('训练项目', 'Exercises')}>
    <Typography component="h2" fontWeight={700}>{text('训练项目', 'Exercises')} · {exercises.length}</Typography>
    {exercises.map((item,index) => <Button key={item.item_id} fullWidth component={RouterLink}
      to={'#' + exerciseAnchorId(plan, item.item_id)} state={location.state}
      sx={{minHeight:48, textAlign:'left', justifyContent:'space-between', gap:1.5, borderBottom:1, borderColor:'divider'}}>
      <Box component="span" sx={{overflowWrap:'anywhere'}}>{index + 1}. {item.name}</Box>
      <Box component="span" sx={{flexShrink:0}}>{text('查看安排','View')} ›</Box>
    </Button>)}
  </Box>;
}
