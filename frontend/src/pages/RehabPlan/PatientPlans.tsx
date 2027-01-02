import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { readTrainingCycles } from '../../services/trainingCycles';
import VoiceInput from '../../components/common/VoiceInput';
import VideoRecorder from '../../components/common/VideoRecorder';
import ProgressOverview, { trainingReview } from './ProgressOverview';
import WorkspaceLead from '../../components/common/WorkspaceLead';
import { Chip, LinearProgress } from '@mui/material';
import { FitnessCenter, Restaurant, Medication, Psychology, Assignment, MonitorHeart, School, Healing, AutoAwesome, ArrowBack, Refresh, History, ChevronRight, PlayCircleOutline } from '@mui/icons-material';
import PatientDoctorHandoff from '../../components/Communication/PatientDoctorHandoff';
import { WorkspaceHistory, usePageBack } from '../../components/Layout/useWorkspaceHistory';
import { useInterface } from '../../interface/InterfaceProvider';
import { formatAppDate } from '../../utils/dateTime';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, ButtonBase, Card, CardContent, CircularProgress, Container, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { useSelector } from 'react-redux';
import { Link as RouterLink, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { RootState } from '../../store';
import { rehabPublications, type DietDiaryEntry, type MealDraft, type PatientRehabAttachment, type PatientRehabFeedback, type PatientTrainingCycle, type PublishedRehabPlan, type RehabInterventionType } from '../../services/rehabPublications';
import { patientDomainErrorCopy } from '../../services/patientErrors';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { API_BASE_URL } from '../../config/api';
import { patientQuestionnairePath, patientQuestionnaireStatus, validQuestionnaireTaskId } from '../../utils/patientSelfQuestionnaire';
import { DietDiaryDetails, DietDiaryFields, Nutrition } from './DietDiaryFields';
import { doseTimes, MedicationDoseDetails, MedicationDoseForm } from './MedicationDose';
import PatientTrainingGuide from './PatientTrainingGuide';
import RehabReports from './RehabReports';
import { PoseAnalysisCard } from '../../components/Rehab/PoseAnalysisCard';

import { categories, validPatientFeedback, validPatientPlan } from '../../utils/patientRehabScope';
export { validPatientFeedback, validPatientPlan } from '../../utils/patientRehabScope';

const categoryIcons = {
  exercise: FitnessCenter, diet: Restaurant, medication: Medication, psychology: Psychology,
  questionnaire: Assignment, monitoring: MonitorHeart, education: School, physiotherapy: Healing,
};

const categoryTone: Record<RehabInterventionType, { color: string; bg: string }> = {
  exercise: { color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.14)' },
  diet: { color: '#34d399', bg: 'rgba(52, 211, 153, 0.14)' },
  medication: { color: '#fbbf24', bg: 'rgba(251, 191, 36, 0.16)' },
  psychology: { color: '#a78bfa', bg: 'rgba(167, 139, 250, 0.15)' },
  questionnaire: { color: '#2dd4bf', bg: 'rgba(45, 212, 191, 0.14)' },
  monitoring: { color: '#2dd4bf', bg: 'rgba(45, 212, 191, 0.14)' },
  education: { color: '#60a5fa', bg: 'rgba(96, 165, 250, 0.14)' },
  physiotherapy: { color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.14)' },
};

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
  const played = useRef(false);
  useEffect(() => {
    played.current = false;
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
    if (video) { played.current = false; onVideo?.(item.id, false); }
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
    onTimeUpdate={event => {
      if (!played.current && event.currentTarget.currentTime > 0) {
        played.current = true;
        onVideo?.(item.id, true);
      }
    }} onError={fail} style={{ maxWidth: '100%', maxHeight: 280 }} />;
  return <img src={url} alt={item.name} onError={fail} style={{ maxWidth: '100%', maxHeight: 240, objectFit: 'contain' }} />;
}

function JournalAttachments({ planId, items }: { planId: string; items?: PatientRehabAttachment[] }) {
  const [show, setShow] = useState(false);
  if (!items?.length) return null;
  return <>
    <Button aria-expanded={show} onClick={() => setShow(value => !value)}>
      {show ? '收起附件' : items.some(item => item.content_type.startsWith('video/')) ? '查看训练视频' : '查看照片'}
    </Button>
    {show && <FeedbackAttachments planId={planId} items={items} />}
  </>;
}

export function FeedbackAttachments({ planId, items, onVideo }: { planId: string; items?: PatientRehabAttachment[]; onVideo?: VideoState }) {
  if (!items?.length) return null;
  return <Stack spacing={1}>{items.map(item => <FeedbackFile key={planId + item.id} onVideo={onVideo} planId={planId} item={item} />)}</Stack>;
}

function FeedbackForm({ plan, itemId, isExercise, onSaved, onUnavailable, slot, incomingVideo }: { slot?: string; plan: PublishedRehabPlan; itemId: string; isExercise: boolean; onSaved: (notice: string) => void; onUnavailable: () => void; incomingVideo?: File | null }) {
  const { label: uiLabel, text } = useInterface();
  const isDiet = plan.items.some(item => item.item_id === itemId && item.intervention_type === 'diet');
  const [mealType, setMealType] = useState<DietDiaryEntry['meal_type'] | ''>('');
  const [foods, setFoods] = useState('');
  const [draft, setDraft] = useState<MealDraft | null>(null);
  const review = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (draft) review.current?.scrollIntoView({ block: 'center' });
  }, [draft]);
  const [accepted, setAccepted] = useState(false);
  const [recognizing, setRecognizing] = useState(false);
  const clearEstimate = () => { setDraft(null); setAccepted(false); };
  const [status, setStatus] = useState<PatientRehabFeedback['execution_status'] | ''>('');
  const [feelings, setFeelings] = useState('');
  const [when, setWhen] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [uploadProgress, setUploadProgress] = useState<number>();
  const [files, setFiles] = useState<File[]>([]);
  useEffect(() => {
    if (!incomingVideo) return;
    setFiles(current => current.some(f => f === incomingVideo) ? current : [incomingVideo, ...current].slice(0, 4));
  }, [incomingVideo]);
  const attempt = useRef<string | null>(null);
  const uploaded = useRef<{ key: string; id: string }[]>([]);
  const changed = () => {
    if (isDiet && attempt.current) uploaded.current = [];
    attempt.current = null; setError('');
  };
  const recognize = async () => {
    if (pending || recognizing || !isDiet || !files.length) return;
    setRecognizing(true); changed(); clearEstimate();
    try {
      const { data } = await rehabPublications.mealDraft(plan.id, plan.version_id, itemId, files[0], foods.trim());
      if (!data?.estimate || !data.food_and_portions) throw new Error();
      setDraft(data);
    } catch {
      setError(text('无法估算，请更换照片或手动填写。', 'Unable to estimate. Try another photo or enter your meal manually.'));
    } finally { setRecognizing(false); }
  };
  const submit = async () => {
    if (pending || recognizing || (draft && !accepted)) return;
    const diary: DietDiaryEntry | undefined = isDiet && mealType && foods.trim() ? { meal_type: mealType, food_and_portions: foods.trim() } : undefined;
    if (diary && draft && accepted && files.length && diary.food_and_portions === draft.food_and_portions) {
      diary.estimate = draft.estimate;
      diary.estimate_confirmed = true;
    }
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
    setPending(true); setError('');
    try {
      const mediaIds: string[] = [];
      for (const file of files) {
        const key = `${file.name}:${file.size}:${file.lastModified}`;
        const existing = uploaded.current.find(item => item.key === key);
        if (existing) { mediaIds.push(existing.id); continue; }
        setUploadProgress(0);
        const { data } = await rehabPublications.uploadFeedbackMedia(plan.id, file, setUploadProgress);
        setUploadProgress(undefined);
        if (!data?.id) throw new Error('附件没有保存成功');
        uploaded.current.push({ key, id: data.id });
        mediaIds.push(data.id);
      }
      const { data: receipt } = await rehabPublications.submitFeedback(plan.id, { event_id: attempt.current, version_id: plan.version_id,
        prescription_item_id: itemId, training_slot: slot, execution_status: status, feelings: feelings.trim(),
        performed_at: new Date(when).toISOString(), media_ids: mediaIds, ...(diary ? { diet_log: diary } : {}) });
      const saved = receipt?.feedback;
      if (slot && (!saved || saved.plan_id !== plan.id || saved.version_id !== plan.version_id ||
        saved.prescription_item_id !== itemId || saved.training_slot !== slot || saved.event_id !== attempt.current ||
        saved.execution_status !== status)) {
        setError('未收到匹配的训练回执，请保留视频并重试。');
        return;
      }
      const notice = receipt?.pose_binding_pending
        ? text('反馈已保存，视频分析尚未关联。查看执行记录时会重试，无需重复提交。', 'Feedback saved. Video analysis will reconnect when you open the record. No need to resubmit.')
        : isDiet ? text('饮食记录已提交，医护可以查看。', 'Your care team can now see your meal entry.')
        : isExercise && status !== 'not_done' ? text('执行记录已提交，训练视频等待医护核验。', 'Your activity was recorded; the video awaits clinical review.')
        : uiLabel("反馈已提交，医护可以查看。");
      setFeelings(''); setWhen(''); setStatus(''); setFiles([]); setMealType(''); setFoods(''); clearEstimate();
      uploaded.current = []; attempt.current = null; onSaved(notice);
    } catch (failure) {
      const code = (failure as { response?: { status?: number } })?.response?.status;
      if (code === 403 || code === 404) { onUnavailable(); return; }
      setError(code === 409 ? uiLabel("方案已更新或本次提交发生冲突，请刷新方案后重新确认再提交。") :
        code === 422 ? uiLabel("反馈内容或执行时间不符合要求，请检查后重试。") : uiLabel("反馈提交失败，请检查网络后重试。"));
    } finally { setPending(false); setUploadProgress(undefined); }
  };
  return <Stack spacing={1.5} sx={{ mt: 2 }}>
    <Typography variant="subtitle2">{isDiet ? text('记录一餐', 'Log a meal') : uiLabel("填写执行情况和感受")}</Typography>
    {isDiet && <DietDiaryFields mealType={mealType} food={foods} disabled={pending || recognizing}
      onMealType={value => { changed(); setMealType(value); }} onFood={value => { changed(); clearEstimate(); setFoods(value); }} />}
    <TextField select label={isDiet ? text('饮食安排执行情况', 'Following your diet plan') : uiLabel("执行情况")} size="small" value={status} disabled={pending} onChange={event => { changed(); setStatus(event.target.value as PatientRehabFeedback['execution_status']); }}>
      <MenuItem value="completed">{uiLabel("已执行")}</MenuItem><MenuItem value="partial">{uiLabel("部分执行")}</MenuItem><MenuItem value="not_done">{uiLabel("未执行")}</MenuItem>
    </TextField>
    <TextField label={isDiet ? text('用餐时间', 'Meal time') : uiLabel("执行时间")} type="datetime-local" size="small" value={when} disabled={pending} onChange={event => { changed(); setWhen(event.target.value); }} InputLabelProps={{ shrink: true }} />
    <TextField label={isDiet ? text('感受或备注（选填）', 'How you felt or notes (optional)') : uiLabel("您的感受或遇到的问题")} multiline minRows={2} value={feelings} disabled={pending} inputProps={{ maxLength: 2000 }} onChange={event => { changed(); setFeelings(event.target.value); }} />
    <VoiceInput value={feelings} disabled={pending} limit={2000} onChange={value => { changed(); setFeelings(value); }} />
    {isExercise && <Typography variant="body2" color="text.secondary">{uiLabel("已执行或部分执行时，请上传训练视频供医护核验；未执行可不上传。")}</Typography>}
    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
      {isExercise && <VideoRecorder disabled={pending || recognizing} onRecorded={file => {
        changed();
        clearEstimate();
        uploaded.current = [];
        setFiles(current => [...current, file].slice(0, 4));
      }} />}
      <Button component="label" disabled={pending || recognizing}>{isDiet ? text('上传餐食照片（选填）', 'Add meal photos (optional)') : uiLabel("上传图片或视频")}{' '}
        <input hidden type="file" accept={isDiet ? 'image/jpeg,image/png,image/webp' : 'image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime,.mov'} multiple onChange={event => {
          changed();
          const selected = Array.from(event.target.files || []);
          event.target.value = '';
          if (isDiet && (selected.length > 4 || selected.some(file => !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024))) {
            setError(text('最多选择 4 张 JPG、PNG 或 WebP 照片，每张不超过 8 MB。', 'Select up to four JPG, PNG or WebP photos of up to 8 MB each.'));
            return;
          }
          clearEstimate(); uploaded.current = []; setFiles(selected.slice(0, 4));
        }} />
      </Button>
    </Stack>
    {files.map(file => <Typography key={`${file.name}:${file.size}:${file.lastModified}`} variant="body2">{file.name}</Typography>)}
    {isDiet && files.length > 0 && <Paper variant="outlined" sx={{ p: 2 }}>
      <Stack spacing={1.25}>
        <Typography variant="caption">{text('仅识别第一张照片。照片和填写的食物描述将发送给视觉模型，请避开人脸和个人信息。', 'Only the first photo and food description are sent to the vision model. Avoid faces and personal data.')}</Typography>
        <Stack direction="row" flexWrap="wrap" gap={1}>
          <Button startIcon={<AutoAwesome />} variant={draft ? "outlined" : "contained"} disabled={pending || recognizing} onClick={recognize}>
            {recognizing ? text('正在估算…', 'Estimating…') : foods ? text('按填写内容重新估算', 'Re-estimate with corrections') : text('识别餐食与营养', 'Estimate from photo')}
          </Button>
          <Button disabled={pending || recognizing} onClick={() => { changed(); clearEstimate(); setFiles([]); uploaded.current = []; }}>{text('移除照片', 'Remove photos')}</Button>
        </Stack>
        {draft && <Stack spacing={1} ref={review} aria-live="polite">
          <Typography variant="subtitle2">{accepted ? text('已确认 · 仅供参考', 'Confirmed · Estimate only') : text('请核对食物和份量', 'Check the foods and portions')}</Typography>
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{draft.food_and_portions}</Typography>
          <Nutrition estimate={draft.estimate} />
          {draft.comparison?.map(line => <Typography variant="body2" key={line}>{line}</Typography>)}
          <Typography variant="caption">{text('修改食物将清除估算', 'Editing clears the estimate.')}</Typography>
          {!accepted && <Button disabled={pending} variant="contained" onClick={() => { changed(); setFoods(draft.food_and_portions); setAccepted(true); }}>{text('确认并填入本餐', 'Confirm and use')}</Button>}
          <Button disabled={pending} onClick={() => { changed(); clearEstimate(); }}>{text('不使用估算', 'Discard estimate')}</Button>
        </Stack>}
      </Stack>
    </Paper>}
    {error && <Alert severity="error">{error}</Alert>}
    {pending && <Typography role="status">{uploadProgress === undefined ? '正在提交反馈…' : `正在上传附件 · ${uploadProgress}%`}</Typography>}
    <Box><Button variant={isDiet && files.length > 0 && !accepted ? "outlined" : "contained"} disabled={pending || recognizing || Boolean(draft && !accepted)} onClick={submit}>{isDiet ? text('提交饮食记录', 'Submit meal entry') : uiLabel("提交反馈")}</Button></Box>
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

function SupplementForm({ planId, feedbackId, onSaved }: { planId: string; feedbackId: string; onSaved: (pending: boolean) => void }) {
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
      const { data: receipt } = await rehabPublications.supplement(planId, feedbackId, { event_id: attempt.current, note: note.trim(), media_ids: [uploaded.current.id] });
      setNote(''); setFile(null); attempt.current = null; uploaded.current = null; onSaved(!!receipt?.pose_binding_pending);
    } catch { setError(uiLabel("补充提交失败，请刷新反馈或重试。")); }
    finally { setPending(false); }
  };
  return <Stack spacing={1} sx={{ mt: 1 }}>
    <TextField label={uiLabel("补充说明")} value={note} disabled={pending} multiline onChange={event => { setNote(event.target.value); attempt.current = null; }} />
    <VoiceInput value={note} disabled={pending} limit={2000} onChange={value => { setNote(value); attempt.current = null; }} />
    <Button variant="outlined" component="label" disabled={pending}>{uiLabel("选择补充训练视频")}{' '}<input hidden type="file" accept="video/mp4,video/webm" onChange={event => { setFile(event.target.files?.[0] || null); attempt.current = null; event.target.value = ''; }} />
    </Button>
    {file && <Typography variant="body2">{file.name}</Typography>}
    {error && <Alert severity="error">{error}</Alert>}
    <Box><Button variant="contained" disabled={pending} onClick={submit}>{uiLabel("提交补充，等待医护重新核验")}</Button></Box>
  </Stack>;
}

function ScheduledFeedback({ chosen, choose, ...props }: React.ComponentProps<typeof FeedbackForm> & {
  chosen?: string; choose: (slot: string) => void;
}) {
  const pending = props.plan.training_today?.items.filter(row => row.item_id === props.itemId && row.status === 'pending') ?? [];
  const slot = pending.find(row => row.slot === chosen)?.slot ?? pending[0]?.slot;
  const [visited, setVisited] = useState<string[]>([]);
  useEffect(() => {
    if (slot) setVisited(values => values.includes(slot) ? values : [...values, slot]);
  }, [slot]);
  if (!slot) return <Alert severity="info">本项今天没有待提交的训练。</Alert>;
  return <Box sx={{ mt: 2 }}>
    <TextField fullWidth select size="small" label="训练场次（北京时间）" value={slot} onChange={event => choose(event.target.value)}>
      {pending.map(row => <MenuItem key={row.slot} value={row.slot}>{row.slot.replace('T', ' ')}</MenuItem>)}
    </TextField>
    {pending.filter(row => row.slot === slot || visited.includes(row.slot)).map(row =>
      <Box key={row.slot} hidden={row.slot !== slot}><FeedbackForm {...props} slot={row.slot} /></Box>)}
  </Box>;
}

function PlanSummary({ plan, history, onFeedbackSaved, onUnavailable }: { plan: PublishedRehabPlan; history: PatientRehabFeedback[]; onFeedbackSaved: () => void; onUnavailable: () => void }) {
  const { label: uiLabel } = useInterface();
  const { hash, key, state } = useLocation();
  const visit = useContext(WorkspaceHistory)?.current;
  const [returnAnchor] = useState(visit?.exerciseReturn?.anchor);
  const actorId = useSelector((s: RootState) => s.auth.user?.id);
  const assistantUrl = '/app/patient/assistant?version=' + plan.version_id;
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [recordedVideos, setRecordedVideos] = useState<Record<string, File>>({});
  const choose = (id: string, slot: string) => setChosen(values => ({ ...values, [id]: slot }));
  const next = plan.training_today?.items.find(row => row.status === 'pending');
  const firstExercise = plan.items.find(item => item.item_id === next?.item_id) ?? plan.items.find(item => item.intervention_type === 'exercise');
  const resumed = returnAnchor && plan.items.find(item => item.intervention_type === 'exercise'
    && exerciseAnchorId(plan, item.item_id) === returnAnchor);
  const target = resumed || (hash === '#diet-feedback' ? plan.items.find(item => item.intervention_type === 'diet')
    : hash === '#patient-feedback' ? firstExercise : plan.items.find(item =>
    item.intervention_type === 'exercise' && hash === '#' + exerciseAnchorId(plan, item.item_id)));
  const [open, setOpen] = useState(target?.item_id);
  const groups = (Object.keys(categories) as RehabInterventionType[])
    .map(type => ({ type, items: plan.items.filter(item => item.intervention_type === type) }))
    .filter(group => group.items.length);
  const [receipt, setReceipt] = useState<{id: string; notice: string}>();
  const detailHeadingRef = useRef<HTMLDivElement | null>(null);
  const openItem = (itemId: string) => {
    setReceipt(undefined);
    setOpen(itemId);
    requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: 'auto' });
      detailHeadingRef.current?.focus({ preventScroll: true });
    });
  };
  useEffect(() => {
    if (target) setOpen(target.item_id);
  }, [key, target]);

  const flatItems = groups.flatMap(({ type, items }) => items.map((item, idx) => ({ type, item, idx, count: items.length })));
  const activeEntry = open ? flatItems.find(entry => entry.item.item_id === open) : undefined;
  const activeIndex = activeEntry ? flatItems.findIndex(entry => entry.item.item_id === activeEntry.item.item_id) : -1;
  const activeNext = activeIndex >= 0 ? flatItems[activeIndex + 1]?.item : undefined;

  if (activeEntry) {
    const { type, item, idx, count } = activeEntry;
    const record = history.find(row => row.version_id === plan.version_id && row.prescription_item_id === item.item_id);
    const panel = 'panel-' + exerciseAnchorId(plan, item.item_id);
    const saved = (notice = uiLabel('执行反馈已保存，待医护核验。')) => {
      setReceipt({ id: item.item_id, notice });
      setOpen(current => current === item.item_id ? undefined : current);
      onFeedbackSaved();
    };
    const dose = [['sets', '组'], ['reps', '次'], ['duration_minutes', '分钟']]
      .filter(([field]) => Number(item.schedule?.[field]) > 0)
      .map(([field, unit]) => String(item.schedule?.[field]) + ' ' + uiLabel(unit)).join(' · ');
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
          onSaved={ok => ok ? saved(uiLabel('该次用药记录已保存。')) : onFeedbackSaved()} onUnavailable={onUnavailable} />
      : item.training_slots ? <ScheduledFeedback key={versionedItem} plan={plan} itemId={item.item_id} isExercise
          chosen={chosen[item.item_id]} choose={slot => choose(item.item_id, slot)} onSaved={saved} onUnavailable={onUnavailable} />
      : <FeedbackForm key={versionedItem} plan={plan} itemId={item.item_id}
          isExercise={isExercise} incomingVideo={recordedVideos[versionedItem]} onSaved={saved} onUnavailable={onUnavailable} />;
    const arrangement = ([['训练时间（北京时间）', item.training_slots?.map(t => t.replace('T', ' '))], ['安排', item.schedule], ['疗程', item.course], ['执行要求', item.execution_requirements], ['饮食内容', item.diet_fields], ['用药内容', item.medication_fields], ['心理内容', item.psychology_fields], ['医护提示', item.patient_instructions], ['注意事项', item.contraindications]] as const).map(([label, value]) => {
      const formatted = displayValue(value);
      if (!formatted) return null;
      return <Typography key={label} variant="body2" sx={{ overflowWrap: 'anywhere' }}>{uiLabel(label)} · {formatted}</Typography>;
    });
    const Icon = categoryIcons[type];
    return <Stack spacing={2} ref={detailHeadingRef} tabIndex={-1} sx={{ outline: 'none' }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1}
        sx={{ position: 'sticky', top: 0, zIndex: 2, py: 0.5, bgcolor: 'background.paper', borderBottom: 1, borderColor: 'divider' }}>
        <Button startIcon={<ArrowBack />} variant="text" onClick={() => setOpen(undefined)} sx={{ minHeight: 44, px: 1 }}>
          {uiLabel('返回方案列表')}
        </Button>
        <Stack direction="row" spacing={0.75} alignItems="center">
          <Icon color="primary" fontSize="small" />
          <Typography variant="body2" color="text.secondary">
            {uiLabel(categories[type])} · {idx + 1} / {count}
          </Typography>
        </Stack>
      </Stack>
      <Box sx={{
        pt: 0.5, overflowWrap: 'anywhere',
      }} id={isExercise ? exerciseAnchorId(plan, item.item_id) : undefined} tabIndex={isExercise ? -1 : undefined}>
        <Stack spacing={1.5} id={panel}>
          <Box>
            <WorkspaceHeading mb={0} title={item.name} />
            {dose && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{dose}</Typography>}
          </Box>
          {isExercise && <Stack direction="row" flexWrap="wrap" gap={1} sx={{ '& > a, & > button': { minHeight: 44 } }}>
            <Button component={RouterLink} to={assistantUrl} startIcon={<AutoAwesome />}
              onClick={() => { if (visit) visit.exerciseReturn = { anchor: exerciseAnchorId(plan, item.item_id) }; }}
              state={{ actorId, version: plan.version_id, actionName: item.name }}>{uiLabel('问康复助手')}</Button>
            <PatientDoctorHandoff compact onConversation={conversationId => {
              if (visit) visit.exerciseReturn = {
                anchor: exerciseAnchorId(plan, item.item_id),
                question: { conversationId, name: item.name },
              };
            }} />
          </Stack>}
          {item.intervention_type === 'questionnaire' ? <QuestionnairePlanItem item={item} /> : <>
            {item.description && <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.description}</Typography>}
            {isExercise ? <Box sx={{ mt: 1 }}><PatientTrainingGuide key={versionedItem} arrangement={arrangement}
              feedbackRequest={!plan.completion && ((firstExercise === item && hash === '#patient-feedback')
                || (chosen[item.item_id] && hash === '#' + exerciseAnchorId(plan, item.item_id))) ? key : undefined}
              onVideoRecorded={file => setRecordedVideos(prev => ({ ...prev, [versionedItem]: file }))}
              videoUrl={videoUrl} imageUrls={imageUrls} feedback={feedback} /></Box> : <>
              {imageUrls.length > 0 && <Box sx={{ my: 1 }}>
                <Typography variant="body2" gutterBottom>{uiLabel("本项指导图片")}</Typography>
                <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                  {imageUrls.map((imgUrl, i) => (
                    <img key={`${imgUrl}-${i}`} src={imgUrl} alt={uiLabel(`指导图片 ${i + 1}`)}
                      style={{ maxWidth: '100%', maxHeight: 280, borderRadius: 12, objectFit: 'contain' }} />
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
            {record && <PreviousFeedback planId={plan.id} record={record} isExercise={isExercise} />}
          </>}
          {activeNext && <Box sx={{ pt: 1.5, borderTop: 1, borderColor: 'divider' }}>
            <Button fullWidth variant="outlined" endIcon={<ChevronRight />} onClick={() => openItem(activeNext.item_id)}>
              {uiLabel('下一项')} · {activeNext.name}
            </Button>
          </Box>}
        </Stack>
      </Box>
    </Stack>;
  }

  return <Stack spacing={2}>
    <WorkspaceHeading mb={0} title={plan.content.name || uiLabel("康复方案")} />
    {!!plan.training_today?.total && <Paper variant="outlined" sx={{ p: 2 }}>
      <Typography variant="h6" role="status">今日训练 · 已提交 {plan.training_today.submitted}/{plan.training_today.total}</Typography>
      {plan.training_today.items.map(row => <Stack sx={{ mt: 1 }} key={row.item_id + row.slot} direction="row" alignItems="center" justifyContent="space-between" gap={1}>
        <Typography variant="body2">{row.slot.slice(11)} · {row.name}</Typography>
        {row.feedback_id && row.status !== 'submitted' ? <Button component={RouterLink} to={'#feedback-' + row.feedback_id} state={state}>
          {row.status === 'verified' ? '查看指导' : '去补交'}
        </Button> : row.feedback_id ? <Typography variant="body2" color="text.secondary" sx={{ flexShrink: 0 }}>
          等待指导
        </Typography> : <Button component={RouterLink} to={'#' + exerciseAnchorId(plan, row.item_id)} state={state}
          aria-label={row.slot.slice(11) + ' ' + row.name + ' 去训练'} onClick={() => choose(row.item_id, row.slot)}>去训练</Button>}
      </Stack>)}
    </Paper>}
    {plan.completion && <Alert severity="success">
      {uiLabel('本阶段康复已完成')} · {dateText(plan.completion.completed_at)}
      <Typography sx={{ whiteSpace: 'pre-wrap' }}>{plan.completion.note}</Typography>
      <Button component={RouterLink} to={'/app/rehab-progress?expanded=' + encodeURIComponent(plan.id)}>
        {uiLabel('查看本方案进展与报告')}
      </Button>
    </Alert>}
    {(plan.published_at || plan.content.goal || plan.content.description || plan.content.start_date || plan.content.patient_instructions) && (
      <Stack spacing={1} sx={{ p: 1.75, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover' }}>
        {plan.content.goal && (
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere', fontWeight: 500 }}>
            {plan.content.goal}
          </Typography>
        )}
        {plan.content.description && (
          <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {plan.content.description}
          </Typography>
        )}
        {plan.content.patient_instructions && (
          <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {plan.content.patient_instructions}
          </Typography>
        )}
        <Stack direction="row" spacing={1.5} flexWrap="wrap" useFlexGap>
          {plan.content.start_date && (
            <Typography variant="caption" color="text.secondary">
              {dateText(plan.content.start_date)}{plan.content.end_date ? ` – ${dateText(plan.content.end_date)}` : ''}
            </Typography>
          )}
          <Typography variant="caption" color="text.secondary">
            {uiLabel('发布于')} {dateText(plan.published_at)}
          </Typography>
        </Stack>
      </Stack>
    )}
    <Box component="nav" aria-label={uiLabel('方案导航')} sx={{pt:1.5,borderTop:1,borderColor:'divider'}}>
      <Stack direction="row" flexWrap="wrap" useFlexGap spacing={1} sx={{
        '& a': { minHeight: 44, flex: { xs: '1 1 7rem', sm: '0 1 auto' }, px: 1 },
        '& a.MuiButton-contained': { flexBasis: { xs: '100%', sm: 'auto' } },
      }}>
        {!plan.completion && !plan.training_today && firstExercise && <Button startIcon={<FitnessCenter />} component={RouterLink} to="#patient-feedback" state={state} variant="contained">
          {uiLabel("记录训练")}
        </Button>}
        <Button startIcon={<History />} component={RouterLink} to="#execution-history" state={{...state, fromPlan:true}} variant="outlined">{uiLabel('执行记录')}</Button>
        <Button variant="outlined" startIcon={<AutoAwesome />} component={RouterLink} to={assistantUrl}>{uiLabel('问问助手')}</Button>
      </Stack>
    </Box>
    {flatItems.length > 0 && (() => {
      const recordedCount = flatItems.filter(({ item }) =>
        history.some(row => row.version_id === plan.version_id && row.prescription_item_id === item.item_id),
      ).length;
      const pct = Math.round((recordedCount / flatItems.length) * 100);
      return (
        <Box sx={{ p: 1.5, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover' }}>
          <Stack direction="row" justifyContent="space-between" alignItems="center" mb={0.75}>
            <Typography variant="body2" fontWeight={600}>
              {uiLabel('本方案已记录')} {recordedCount} / {flatItems.length} {uiLabel('项')}
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
              {pct}%
            </Typography>
          </Stack>
          <LinearProgress variant="determinate" value={pct} sx={{ height: 6, borderRadius: 'var(--radius-pill)' }} />
        </Box>
      );
    })()}
    {groups.map(({type, items}, groupIndex) => {
      const Icon = categoryIcons[type];
      return <Box key={type} id={type === 'exercise' ? 'patient-feedback' : type === 'diet' ? 'diet-feedback' : undefined}
        tabIndex={-1} sx={{ scrollMarginTop: 96, pt: groupIndex === 0 ? 1 : 0.5 }}>
        <Stack direction="row" spacing={1.25} alignItems="center" mb={1.5}>
          <Box sx={{
            width: 32, height: 32, borderRadius: 'var(--radius-inset)',
            display: 'grid', placeItems: 'center',
            bgcolor: categoryTone[type].bg, color: categoryTone[type].color, flexShrink: 0,
          }}>
            <Icon fontSize="small" />
          </Box>
          <Typography variant="subtitle1" component="h2" fontWeight={700} sx={{ lineHeight: 1.2 }}>
            {uiLabel(categories[type])}
          </Typography>
          <Chip size="small" label={`${items.length} ${uiLabel('项')}`}
            sx={{ height: 22, fontSize: 12, fontWeight: 600, bgcolor: 'action.hover', color: 'text.secondary' }} />
        </Stack>
        <Box sx={{
          display: 'grid',
          gridTemplateColumns: '1fr',
        }}>{items.map((item, index) => {
            const nextItem = items[index + 1] ?? groups[groupIndex + 1]?.items[0];
            const panel = 'panel-' + exerciseAnchorId(plan, item.item_id);
            const record = history.find(row => row.version_id === plan.version_id && row.prescription_item_id === item.item_id);
            const dose = [['sets','组'],['reps','次'],['duration_minutes','分钟']]
              .filter(([field]) => Number(item.schedule?.[field]) > 0)
              .map(([field, unit]) => String(item.schedule?.[field]) + ' ' + uiLabel(unit)).join(' · ');
            const isExercise = item.intervention_type === 'exercise';
            const hasVideo = Boolean(item.guidance_video_url?.trim());
            const firstImageRaw = (item.guidance_image_urls || []).map(url => (url || '').trim()).find(Boolean) || '';
            const thumbUrl = /^https?:\/\/\S+$/i.test(firstImageRaw) ? firstImageRaw
              : /^\/api\/rehabilitation\/exercises\/media\/[a-f\d]{32}\.(jpg|jpeg|png|webp)$/i.test(firstImageRaw)
                ? API_BASE_URL + firstImageRaw.slice('/api'.length) : '';
            const hasImages = Boolean(thumbUrl || item.guidance_image_urls?.some(url => url?.trim()));
            const statusLabel = record
              ? uiLabel(record.execution_status === 'not_done' ? '未执行' : record.execution_status === 'partial' ? '部分执行' : '已执行')
              : undefined;
            const statusColor = !record ? 'default'
              : record.execution_status === 'completed' ? 'success'
              : record.execution_status === 'partial' ? 'warning' : 'default';
            const isLast = index === items.length - 1;
            const metaParts = [
              dose,
              hasVideo ? uiLabel('含视频') : hasImages ? uiLabel('含图解') : '',
              record ? dateText(record.performed_at) : '',
            ].filter(Boolean);
            return <Box key={item.item_id}
              id={isExercise ? exerciseAnchorId(plan, item.item_id) : undefined} tabIndex={isExercise ? -1 : undefined}
              sx={{
                scrollMarginTop: 96,
                borderBottom: isLast ? 'none' : '1px solid',
                borderColor: 'divider',
              }}>
              <ButtonBase id={panel + '-toggle'} onClick={() => openItem(item.item_id)}
                sx={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  textAlign: 'left',
                  gap: 1.5,
                  px: 1,
                  mx: -1,
                  py: 1.5,
                  minHeight: 62,
                  borderRadius: 'var(--radius-inset)',
                  transition: 'background-color 140ms ease',
                  '&:hover': { bgcolor: 'action.hover' },
                  '&:hover .plan-row-arrow': { transform: 'translateX(3px)', color: 'primary.main' },
                }}>
                {thumbUrl ? (
                  <Box
                    component="img"
                    src={thumbUrl}
                    alt=""
                    aria-hidden
                    sx={{
                      flexShrink: 0,
                      width: 60,
                      height: 44,
                      borderRadius: 'var(--radius-inset)',
                      objectFit: 'cover',
                      bgcolor: 'background.default',
                    }}
                  />
                ) : hasVideo ? (
                  <Box component="span" aria-hidden sx={{
                    flexShrink: 0,
                    display: 'grid',
                    placeItems: 'center',
                    width: 44,
                    height: 44,
                    borderRadius: 'var(--radius-inset)',
                    bgcolor: categoryTone[type].bg,
                    color: categoryTone[type].color,
                  }}>
                    <PlayCircleOutline fontSize="small" />
                  </Box>
                ) : (
                  <Box component="span" aria-hidden sx={{
                    flexShrink: 0,
                    display: 'grid',
                    placeItems: 'center',
                    width: 34,
                    height: 34,
                    borderRadius: '50%',
                    fontWeight: 700,
                    fontSize: 13,
                    bgcolor: record?.execution_status === 'completed' ? 'success.main' : categoryTone[type].bg,
                    color: record?.execution_status === 'completed' ? 'success.contrastText' : categoryTone[type].color,
                  }}>{index + 1}</Box>
                )}
                <Box component="span" sx={{ minWidth: 0, flex: 1, overflowWrap: 'anywhere' }}>
                  <Typography component="span" variant="subtitle2" fontWeight={700}
                    sx={{ display: 'block', fontSize: 15, lineHeight: 1.35, color: 'text.primary' }}>
                    {item.name}
                  </Typography>
                  <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap sx={{ mt: 0.25 }}>
                    {statusLabel && <Chip size="small" color={statusColor} variant="filled" label={statusLabel}
                      sx={{ height: 20, fontSize: 11 }} />}
                    <Typography component="span" variant="body2" color="text.secondary" sx={{ fontSize: 13 }}>
                      {metaParts.length ? metaParts.join(' · ') : uiLabel('点击查看详情与记录')}
                    </Typography>
                  </Stack>
                </Box>
                <Stack direction="row" spacing={0.25} alignItems="center" sx={{ flexShrink: 0, color: 'text.secondary' }}>
                  <Typography component="span" variant="body2" sx={{ display: { xs: 'none', sm: 'inline' }, fontSize: 13 }}>
                    {uiLabel('查看')}
                  </Typography>
                  <ChevronRight className="plan-row-arrow" sx={{ fontSize: 20, transition: 'transform 140ms ease, color 140ms ease' }} />
                </Stack>
              </ButtonBase>
              {receipt?.id === item.item_id && <Alert severity="success" sx={{ mb: 1.5 }}>
                {receipt.notice}
                {nextItem && <Box><Button onClick={() => openItem(nextItem.item_id)}>{uiLabel('下一项')} · {nextItem.name}</Button></Box>}
                {!nextItem && <Box><Button component={RouterLink} to="#execution-history" state={{...state, fromPlan:true}}>{uiLabel('查看执行记录')}</Button></Box>}
              </Alert>}
            </Box>;
          })}</Box>
      </Box>;
    })}
  </Stack>;
}

function PatientCycles({ planId }: { planId: string }) {
  const { label: uiLabel } = useInterface();
  const [cycles, setCycles] = useState<PatientTrainingCycle[]>([]);
  const [cycleTotal, setCycleTotal] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    readTrainingCycles(async skip => (await rehabPublications.trainingCycles(planId, controller.signal, skip)).data).then(result => {
      if (!controller.signal.aborted) { setCycles(result.items); setCycleTotal(result.total); }
    }).catch(() => { if (!controller.signal.aborted) setError(uiLabel("暂时无法读取训练周期。")); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [planId, uiLabel, reload]);
  const loadMore = async () => {
    if (loadingMore || cycles.length >= cycleTotal) return;
    setLoadingMore(true); setError('');
    try {
      const result = await readTrainingCycles(async skip => (await rehabPublications.trainingCycles(planId, undefined, skip)).data, cycles, cycleTotal);
      setCycles(result.items); setCycleTotal(result.total);
    } catch { setError(uiLabel('暂时无法继续读取，已保留当前列表。')); }
    finally { setLoadingMore(false); }
  };
  if (!loading && !error && !cycles.length) return null;
  const accepted = cycles.filter(cycle => cycle.status === "accepted").length;
  return <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 } }}><Stack spacing={1}>
    <Typography variant="h6">{uiLabel("训练周期与验收")}</Typography>
    {error && <Alert severity="error">{error}
      <Box><Button onClick={() => setReload(value => value + 1)}>{uiLabel('重新读取训练周期')}</Button></Box>
    </Alert>}
    {loading && <CircularProgress size={20} aria-label={uiLabel("正在加载训练周期")} />}
    {!error && cycles.length > 0 && <>
      <Typography variant="body2">{uiLabel('已显示的周期中，已验收')} {accepted} / {cycles.length}</Typography>
      <LinearProgress variant="determinate" aria-label={uiLabel('已验收周期')} value={100 * accepted / cycles.length} />
    </>}
    {!loading && !error && cycles.length < cycleTotal && <Button disabled={loadingMore} onClick={loadMore}>{loadingMore ? uiLabel('正在读取周期…') : `${uiLabel('加载更多周期')}（${cycles.length} / ${cycleTotal}）`}</Button>}
    {cycles.map(cycle => <Box key={cycle.id}><Typography>{cycle.title} · {cycle.start_date} – {cycle.end_date}</Typography>
      <Typography variant="body2">{cycle.status === 'accepted' ? uiLabel("医护已完成周期验收") : uiLabel("周期尚未验收")}{cycle.acceptance?.accepted_at ? ` · ${dateText(cycle.acceptance.accepted_at)}` : ''}</Typography>
      {cycle.acceptance?.note && <Typography variant="body2">{uiLabel("医护验收意见：")}{cycle.acceptance.note}</Typography>}</Box>)}
  </Stack></Paper>;
}

function FeedbackReview({ record }: { record: PatientRehabFeedback }) {
  const { label } = useInterface();
  const review = trainingReview(record);
  if (!review) return null;
  return <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
    {label('医护核验：')}{label(review.status === 'verified' ? '通过' :
      review.status === 'return_for_supplement' ? '退回补充' : '待核验')}
    {review.note && ' · ' + review.note}
  </Typography>;
}

function PreviousFeedback({ planId, record, isExercise }: { planId: string; record: PatientRehabFeedback; isExercise: boolean }) {
  const { label } = useInterface();
  const [expanded, setExpanded] = useState(false);
  return <Box sx={{mt:2, overflowWrap:'anywhere'}}>
    <Button size="small" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      {label(expanded ? '收起最近提交的记录' : '查看最近提交的记录')} · {label('执行于')} {dateText(record.performed_at)}
    </Button>
    {expanded && <Box>
      {record.feelings && <Typography variant="body2" sx={{whiteSpace:'pre-wrap'}}>{record.feelings}</Typography>}
      <FeedbackReview record={record} />
      {isExercise && record.attachments?.some(a => a.content_type.startsWith('video/')) &&
        <PoseAnalysisCard planId={planId} feedbackId={record.id} compact />}
    </Box>}
  </Box>;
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
  const firstReturn = data?.items.find(row => trainingReview(row)?.status === 'return_for_supplement');
  const supplement = (row: PatientRehabFeedback) => <Box>
    <Button variant="contained" component={RouterLink} to={'/app/rehab-plans/' + plan.id + '#feedback-' + row.id}
      state={{ returnTo: location.pathname + location.search, returnPlan: plan.id }}>{uiLabel('去补交')}</Button>
  </Box>;
  return <Stack spacing={1.5}>
    <RehabReports context={{ planId: plan.id, role: "patient", publicationId: plan.version_id }}
      initialOutcome={plan.completion && new URLSearchParams(location.search).get('expanded') === plan.id
        ? location.state?.outcomeId : undefined} />
    {!loading && !error && data && data.total > 0 && <ProgressOverview rows={data.items} total={data.total} overview={data.overview} patient
      action={firstReturn && <Stack spacing={1}>
        <Typography variant="body2">{feedbackReference(firstReturn,plan)} · {dateText(firstReturn.performed_at)}</Typography>
        <FeedbackReview record={firstReturn} />
        {supplement(firstReturn)}
      </Stack>} />}
    <Box sx={{ display:'grid', alignItems:'start', gridTemplateColumns:{xs:'minmax(0,1fr)',md:'minmax(0,1.3fr) minmax(0,1fr)'},gap:2 }}>
    <Stack spacing={1}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap">
        <Typography variant="h6">{uiLabel("最近反馈")}</Typography>
        <Button component={RouterLink} to={'/app/rehab-plans/' + plan.id + '#execution-history'}
          state={{ fromProgress:true, returnTo: location.pathname + location.search, returnPlan: plan.id }} endIcon={<ChevronRight />}>全部执行记录</Button>
      </Stack>
      {loading && <CircularProgress size={20} aria-label={uiLabel("正在加载反馈")} />}
      {!!error && <Alert severity="error" action={<Button onClick={reload}>{uiLabel("重试")}</Button>}>
        {patientDomainErrorCopy(error) ?? uiLabel("暂时无法读取训练反馈。")}
      </Alert>}
      {data?.total === 0 && <Typography color="text.secondary">{uiLabel("暂无执行反馈。")}</Typography>}
      {data?.items.map(row => <Box key={row.id} sx={{ overflowWrap: "anywhere", borderLeft:3, borderColor:trainingReview(row)?.status === "return_for_supplement" ? "warning.main" : "divider", pl:1.5, py:0.5 }}>
        <Typography variant="body2" color="text.secondary">{feedbackReference(row, plan)} · {dateText(row.performed_at)}</Typography>
        <DietDiaryDetails meal={row.diet_log} />
        <MedicationDoseDetails dose={row.medication_log} />
        {row.feelings && <Typography variant="body2">{row.feelings}</Typography>}
        {row === firstReturn ? <Typography variant="body2" color="text.secondary">待补交</Typography> : <FeedbackReview record={row} />}
        {row !== firstReturn && trainingReview(row)?.status === 'return_for_supplement' && supplement(row)}
      </Box>)}
    </Stack>
    <Stack spacing={1.5}>
      <PatientCycles key={plan.id} planId={plan.id} />
    </Stack></Box>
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
  const action = progress ? null : searchParams.get('action');
  const intervention = action === 'diet' ? 'diet' : action === 'training' ? 'exercise' : undefined;
  const requestedPage = Number(searchParams.get('page'));
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 1 && requestedPage <= 501 ? requestedPage - 1 : 0;
  const requestedPlan = progress && /^[a-f\d]{24}$/i.test(searchParams.get('expanded') ?? '') ? searchParams.get('expanded') : null;
  const expandedPlan = progress ? (searchParams.get('expanded') ?? (items.find(plan => !plan.completion) ?? items[0])?.id) : '';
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
    rehabPublications.myPlans(page * limit, limit, controller.signal, intervention).then(async ({ data }) => {
      if (controller.signal.aborted) return;
      if (!data || !Array.isArray(data.items) || !data.items.every(item => validPatientPlan(item)) || !Number.isSafeInteger(data.total) || data.total < data.items.length
          || data.skip !== page * limit || data.limit !== limit || data.items.length > limit) throw new Error('方案列表格式异常');
      const lastPage = Math.max(0, Math.ceil(data.total / limit) - 1);
      if (page > lastPage) { setPage(lastPage); return; }
      let visible = intervention ? data.items.filter(plan => !plan.completion &&
        plan.items.some(item => item.intervention_type === intervention)) : data.items;
      // An explicit report link may refer to a plan outside this page.
      if (requestedPlan && !visible.some(plan => plan.id === requestedPlan)) {
        const target = await rehabPublications.myPlan(requestedPlan, controller.signal);
        if (controller.signal.aborted) return;
        if (!validPatientPlan(target.data, requestedPlan)) throw new Error('目标方案不可用');
        visible = [target.data, ...visible];
      }
      setItems(visible);
      setTotal(data.total);
    }).catch(error => { if (!controller.signal.aborted) setError(patientDomainErrorCopy(error) ?? uiLabel("无法加载康复方案，请重试。")); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [page, reload, setPage, uiLabel, intervention, requestedPlan]);
  useEffect(() => {
    const returnPlan = (location.state as { returnPlan?: unknown } | null)?.returnPlan;
    if (loading || typeof returnPlan !== 'string' || !items.some(item => item.id === returnPlan)) return;
    document.getElementById('plan-card-' + returnPlan)?.focus();
  }, [items, loading, location.state]);

  const canTrain = (plan: PublishedRehabPlan) => !plan.completion && plan.items.some(item => item.intervention_type === 'exercise');
  const showTrainingKit = intervention !== 'diet' && !loading && !error && items.some(canTrain);
  return <Container maxWidth="md"><Stack spacing={2}>
    <WorkspaceLead role="patient" compact scene={progress ? 'review' : showTrainingKit ? 'plan' : 'patient'}>
      <Typography component="h1" variant="h4">{progress ? uiLabel("我的康复进展") : uiLabel(intervention === 'diet' ? '饮食记录' : intervention ? '开始训练' : '我的康复方案')}</Typography>
      {progress && <Button component={RouterLink} to="/app/patient/health-records?source=assessments" endIcon={<ChevronRight />}>
        {uiLabel('康复评估')}
      </Button>}
      {intervention && <Button component={RouterLink} to="/app/rehab-plans" endIcon={<ChevronRight />}>{uiLabel('全部方案')}</Button>}
      {!progress && items.length > 0 && <Button sx={{mt:1}} component={RouterLink} to="/app/patient/todos" startIcon={<Assignment />} endIcon={<ChevronRight />}>{uiLabel('查看待办')}</Button>}
    </WorkspaceLead>
    {loading && <CircularProgress size={24} aria-label={uiLabel("正在加载方案")} />}
    {error && <Alert severity="error" action={<Button onClick={() => setReload(value => value + 1)}>{uiLabel("重试")}</Button>}>{error}</Alert>}
    {!loading && !error && items.length === 0 && <Alert severity="info" action={<Button component={RouterLink} to="/app/patient/communications">{uiLabel('联系医护')}</Button>}>{uiLabel(intervention === 'diet' ? '当前没有可记录的饮食任务。' : intervention ? '当前没有可记录的训练任务。' : '暂无医护发布的康复方案。')}</Alert>}
    {[false, true].map(history => {
      const group = items.filter(plan => Boolean(plan.completion) === history);
      if (!group.length) return null;
      return <Stack key={String(history)} spacing={1.5}>
        {(!progress || history) && <Typography variant="h6" component="h2">{uiLabel(history ? '历史方案' : '当前方案')}</Typography>}
        {group.map(plan => {
          const training = !progress && intervention !== 'diet' && canTrain(plan);
          const open = (hash = '') => {
            const back = new URLSearchParams(location.search);
            if (progress) back.set('expanded',plan.id);
            navigate('/app/rehab-plans/' + plan.id + hash, {
              state: { returnTo: location.pathname + (back.size ? '?' + back : ''), returnPlan: plan.id },
            });
          };
          return <Card variant="outlined" key={plan.id} id={'plan-card-' + plan.id} tabIndex={-1} sx={{ scrollMarginTop: 96 }}><CardContent sx={{'@container workspace (max-width: 19rem)': { px:1.5, pt:1.5 }}}><Stack spacing={1}>
            <Stack direction="row" gap={1} justifyContent="space-between" alignItems="center">
              <Typography variant="h6" component="h3" sx={{overflowWrap:'anywhere', textWrap:'balance'}}>{plan.content.name || uiLabel("康复方案")}</Typography>
              <Chip sx={{flexShrink:0}} size="small" color={history ? 'default' : 'success'} label={uiLabel(history ? '已结案' : '已发布')} />
            </Stack>
            <Typography variant="body2" color="text.secondary">{uiLabel("发布时间：")}{dateText(plan.published_at)}</Typography>
            {!progress && plan.content.goal && (
              <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                {plan.content.goal}
              </Typography>
            )}
            {!progress && <Stack direction="row" gap={1} flexWrap="wrap">
              {(Object.keys(categories) as RehabInterventionType[]).map(type => {
                const count = plan.items.filter(item => item.intervention_type === type).length;
                const Icon = categoryIcons[type];
                return count ? <Chip key={type} size="small" icon={<Icon />} label={uiLabel(categories[type]) + ' · ' + count} /> : null;
              })}
            </Stack>}
            <Stack direction="row" gap={1} flexWrap="wrap" pt={progress ? 0 : 1}>
              {!progress && searchParams.get('action') === 'history' &&
                <Button variant="contained" onClick={() => open('#execution-history')}>{uiLabel('执行记录')}</Button>}
              {!progress && !history && searchParams.get('action') === 'diet' && plan.items.some(item => item.intervention_type === 'diet') &&
                <Button variant="contained" onClick={() => open('#diet-feedback')}>{uiLabel('饮食记录')}</Button>}
              {training && <Button variant={['diet','history'].includes(searchParams.get('action') ?? '') ? 'outlined' : 'contained'} startIcon={<FitnessCenter />} onClick={() => open('#patient-feedback')}>{uiLabel('记录训练')}</Button>}
              {progress && <Button onClick={() => setSearchParams(previous => {
                const next = new URLSearchParams(previous);
                if (expandedPlan === plan.id) next.set('expanded', '');
                else next.set('expanded', plan.id);
                return next;
              }, { replace: true })}
              aria-expanded={expandedPlan === plan.id}>{expandedPlan === plan.id ? uiLabel("收起进度") : uiLabel("查看进度")}</Button>}
              <Button variant={intervention || training || history || progress ? "outlined" : "contained"} onClick={() => open()}>{uiLabel("查看方案")}</Button></Stack>
            {progress && expandedPlan === plan.id && <PatientProgressSummary key={plan.id} plan={plan} accountId={accountId} />}
          </Stack></CardContent></Card>;
        })}
      </Stack>;
    })}
    {total > limit && <Stack direction="row" spacing={2} alignItems="center"><Button disabled={loading || page === 0} onClick={() => setPage(page - 1)}>{uiLabel("上一页")}</Button><Typography>第 {page + 1} 页，共 {total} 项</Typography><Button disabled={loading || (page + 1) * limit >= total} onClick={() => setPage(page + 1)}>{uiLabel("下一页")}</Button></Stack>}
  </Stack></Container>;
}

export function PatientPlanDetail() {
  const actor = useSelector((state: RootState) => state.auth.user);
  const { id } = useParams<{ id: string }>();
  return <PatientPlanDetailForActor key={`${actor?.id}:${actor?.role}:${id}`} id={id} accountId={actor?.id || ''} />;
}

function PatientPlanDetailForActor({ id, accountId }: { id?: string; accountId: string }) {
  const { label: uiLabel, text } = useInterface();
  const { returnTo } = usePageBack();
  const navigate = useNavigate();
  const location = useLocation();
  const state = location.state as { returnTo?: unknown; returnPlan?: unknown } | null;
  const destination = typeof state?.returnTo === 'string' &&
      (/^\/app\/rehab-plans\?(?:page=[1-9]\d*&)?action=(?:diet|training|history)(?:&page=[1-9]\d*)?$/.test(state.returnTo) ||
      /^\/app\/(?:patient\/(?:main-dashboard|todos|statistics)|rehab-plans|rehab-progress)(?:\?(?:page=[1-9]\d*(?:&expanded=[a-f\d]{24})?|expanded=[a-f\d]{24}(?:&page=[1-9]\d*)?))?$/i.test(state.returnTo))
    ? state.returnTo : '/app/rehab-plans';
  const visit = useContext(WorkspaceHistory)?.current;
  const journal = location.hash === '#execution-history';
  const [category, setCategory] = useState('');
  const [day, setDay] = useState('');
  const [week, setWeek] = useState<{records:number; completed:number; training_days:number}>();
  const [recent, setRecent] = useState<PatientRehabFeedback[]>([]);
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
  const [outstandingRows, setOutstandingRows] = useState<PatientRehabFeedback[]>([]);
  const [outstandingTotal, setOutstandingTotal] = useState(0);
  const [outstandingLoading, setOutstandingLoading] = useState(false);
  const [outstandingError, setOutstandingError] = useState(false);
  const [targetRow, setTargetRow] = useState<PatientRehabFeedback | null>(null);
  const [targetError, setTargetError] = useState(false);
  const [resolvedTarget, setResolvedTarget] = useState('');
  const [supplementSaved, setSupplementSaved] = useState<'saved' | 'pending' | null>(null);
  const [openSupplements, setOpenSupplements] = useState<string[]>([]);
  const [visitedSupplements, setVisitedSupplements] = useState<string[]>([]);
  const loadedPages = useRef(1);
  const nextRequest = useRef<AbortController | null>(null);
  const targetRevision = new URLSearchParams(location.search).get('revision');
  const targetFeedbackId = /^#feedback-([a-f\d]{24})$/i.exec(location.hash)?.[1];
  useEffect(() => { setSupplementSaved(null); }, [targetFeedbackId]);
  const publishedPlanId = plan?.id;
  const [missingPlan, setMissingPlan] = useState('');
  const reviewPlanId = publishedPlanId || (id && id === missingPlan && targetRevision ? id : undefined);
  const outstandingFeedback = [...outstandingRows];
  const guided = targetRow && targetRow.plan_id === reviewPlanId && targetRow.id === targetFeedbackId && (!plan || targetRow.clinical_review?.status === 'verified' || !!targetRow?.review_history?.length) ? targetRow : null;
  if (!guided && targetRow?.clinical_review?.status === 'return_for_supplement' && !outstandingFeedback.some(row => row.id === targetRow.id)) outstandingFeedback.push(targetRow);

  // The cursor is independent of the journal page. Keep already mounted forms
  // while refreshing, and replace the loaded snapshot only after every page succeeds.
  useEffect(() => {
    if (!publishedPlanId) return;
    const controller = new AbortController();
    nextRequest.current?.abort();
    setOutstandingLoading(true); setOutstandingError(false);
    const requests = Array.from({ length: loadedPages.current }, (_, page) =>
      rehabPublications.feedback(publishedPlanId, page * 20, 20, controller.signal, { review_status: 'return_for_supplement' }));
    Promise.all(requests).then(results => {
      if (controller.signal.aborted) return;
      const rows = new Map<string, PatientRehabFeedback>();
      for (const { data } of results) {
        if (!Array.isArray(data.items) || !Number.isSafeInteger(data.total) || data.total < 0 || data.items.length > 20 ||
            !data.items.every(row => validPatientFeedback(row, publishedPlanId, accountId) && row.clinical_review?.status === 'return_for_supplement')) {
          throw new Error('invalid outstanding feedback page');
        }
        data.items.forEach(row => rows.set(row.id, row));
      }
      setOutstandingRows([...rows.values()]);
      setOutstandingTotal(results[0].data.total);
      loadedPages.current = Math.min(loadedPages.current, Math.max(1, Math.ceil(results[0].data.total / 20)));
    }).catch(() => { if (!controller.signal.aborted) setOutstandingError(true); })
      .finally(() => { if (!controller.signal.aborted) setOutstandingLoading(false); });
    return () => { controller.abort(); nextRequest.current?.abort(); };
  }, [publishedPlanId, accountId, historyReload, reload]);

  const loadMoreOutstanding = async () => {
    if (!publishedPlanId || outstandingLoading || nextRequest.current) return;
    const controller = new AbortController();
    nextRequest.current = controller;
    setOutstandingLoading(true); setOutstandingError(false);
    try {
      const { data } = await rehabPublications.feedback(publishedPlanId, loadedPages.current * 20, 20, controller.signal,
        { review_status: 'return_for_supplement' });
      if (controller.signal.aborted) return;
      if (!Array.isArray(data.items) || !Number.isSafeInteger(data.total) || data.total < 0 || data.items.length > 20 ||
          !data.items.every(row => validPatientFeedback(row, publishedPlanId, accountId) && row.clinical_review?.status === 'return_for_supplement')) {
        throw new Error('invalid outstanding feedback page');
      }
      setOutstandingRows(previous => {
        const rows = new Map(previous.map(row => [row.id, row]));
        data.items.forEach(row => rows.set(row.id, row));
        return [...rows.values()];
      });
      setOutstandingTotal(data.total);
      loadedPages.current += 1;
    } catch { if (!controller.signal.aborted) setOutstandingError(true); }
    finally {
      if (nextRequest.current === controller) nextRequest.current = null;
      if (!controller.signal.aborted) setOutstandingLoading(false);
    }
  };

  useEffect(() => {
    if (!reviewPlanId || !targetFeedbackId) { setTargetRow(null); setResolvedTarget(''); setTargetError(false); return; }
    const controller = new AbortController();
    setResolvedTarget(''); setTargetError(false);
    setTargetRow(null);
    rehabPublications.feedback(reviewPlanId, 0, 1, controller.signal, { feedback_id: targetFeedbackId }).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!Array.isArray(data.items) || data.items.length > 1 || !data.items.every(row =>
        validPatientFeedback(row, reviewPlanId, accountId) && row.id === targetFeedbackId)) throw new Error('invalid target feedback');
      const row = data.items[0];
      if (targetRevision && String(row?.clinical_review?.revision) !== targetRevision) {
        const previous = row?.review_history?.find(entry => String(entry.revision) === targetRevision);
        if (!previous) throw new Error('missing requested review');
        setTargetRow({ ...row, clinical_review: previous, review_history: [previous] });
      } else if (row?.clinical_review?.status === 'return_for_supplement') {
        setTargetRow({ ...row, review_history: undefined });
        setOpenSupplements(current => current.includes(row.id) ? current : [...current, row.id]);
        setVisitedSupplements(current => current.includes(row.id) ? current : [...current, row.id]);
      } else if (row?.clinical_review?.status === 'verified') setTargetRow(row);
      else setResolvedTarget(targetFeedbackId);
    }).catch(() => { if (!controller.signal.aborted) setTargetError(true); });
    return () => controller.abort();
  }, [reviewPlanId, targetFeedbackId, targetRevision, accountId, historyReload, reload]);
  useEffect(() => {
    const controller = new AbortController();
    setError(''); setLoading(true); setMissingPlan('');
    if (!id || !/^[a-f\d]{24}$/i.test(id)) { setError(uiLabel("方案不存在。")); setLoading(false); return () => controller.abort(); }
    rehabPublications.myPlan(id, controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) {
        if (!validPatientPlan(data, id)) throw new Error('方案内容格式异常');
        setPlan(data);
      }
    }).catch(error => {
      if (!controller.signal.aborted) {
        if (error?.response?.status === 403 || error?.response?.status === 404) setPlan(null);
        if (error?.response?.status === 404) setMissingPlan(id);
        setError(error?.response?.status === 403 ? uiLabel("您无权查看该方案。") : error?.response?.status === 404 ? uiLabel("该方案不存在或已撤回。") : uiLabel("无法加载康复方案，请重试。"));
      }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [id, reload, uiLabel]);
  useEffect(() => {
    const controller = new AbortController();
    setWeek(undefined); setHistory([]); setHistoryTotal(0); setHistoryError('');
    if (!plan) return () => controller.abort();
    setHistoryLoading(true);
    rehabPublications.feedback(plan.id, journal ? historyPage * 20 : 0, 20, controller.signal,
      journal ? {journal:true, day:day || undefined, category:category || undefined} : undefined).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!Array.isArray(data.items) || !data.items.every(record => validPatientFeedback(record, plan.id, accountId))
          || !Number.isSafeInteger(data.total) || data.total < data.items.length || data.items.length > 20) throw new Error('invalid feedback page');
      const last = Math.max(0, Math.ceil(data.total / 20) - 1);
      if (!journal) setRecent(data.items);
      setWeek(data.week);
      if (journal && historyPage > last) { setHistoryPage(last); return; }
      setHistory(data.items); setHistoryTotal(data.total);
    }).catch(() => { if (!controller.signal.aborted) setHistoryError(uiLabel("暂时无法读取已提交反馈。")); })
      .finally(() => { if (!controller.signal.aborted) setHistoryLoading(false); });
    return () => controller.abort();
  }, [plan, historyReload, historyPage, accountId, uiLabel, journal, day, category]);
  useEffect(() => {
    if (journal) document.querySelectorAll<HTMLVideoElement>('[id^="panel-"] video').forEach(video => video.pause());
    const anchor = visit?.exerciseReturn?.anchor || location.hash.slice(1);
    if ((!plan && !guided) || !anchor || lastFocused.current === location.key) return;
    const exerciseAnchor = plan?.items.some(item =>
      item.intervention_type === 'exercise' && exerciseAnchorId(plan, item.item_id) === anchor);
    if (!exerciseAnchor && anchor !== 'patient-feedback' && anchor !== 'diet-feedback' && anchor !== 'execution-history' &&
      (!guided || guided.id !== targetFeedbackId) && ![...outstandingFeedback, ...history].some(row => 'feedback-' + row.id === anchor)) return;
    const target = document.getElementById(anchor);
    if (target) {
      lastFocused.current = location.key;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start' });
    }
  }, [plan, history, outstandingFeedback, location.hash, location.key, visit, guided, targetFeedbackId]);
  useEffect(() => {
    const review = targetRow?.clinical_review;
    if (journal || !reviewPlanId || !targetRow || targetRow.id !== targetFeedbackId || targetRow.plan_id !== reviewPlanId
      || !review || (targetRevision && String(review.revision) !== targetRevision) || !trainingReview(targetRow) || review.status === 'pending' || !document.getElementById('feedback-' + targetFeedbackId)) return;
    rehabPublications.readReview(reviewPlanId, targetRow.id, review.revision)
      .then(() => window.dispatchEvent(new Event('notifications:changed'))).catch(() => setTargetError(true));
  }, [journal, reviewPlanId, targetRow, targetFeedbackId, targetRevision]);

  return <Container maxWidth="md"><Stack spacing={2}>
    {journal ? <Box><Button startIcon={<ArrowBack />} onClick={() => {
      if (location.state?.fromProgress) navigate(destination, {replace:true,state:{returnPlan:state?.returnPlan}});
      else if (location.state?.fromPlan) returnTo(location.pathname);
      else navigate(location.pathname, {replace:true, state});
    }}>{uiLabel(location.state?.fromProgress ? "返回康复进度" : "返回方案")}</Button></Box> : <Stack direction="row" flexWrap="wrap" useFlexGap spacing={1}><Button startIcon={<ArrowBack />} onClick={() => navigate(destination, { state: { returnPlan: state?.returnPlan } })}>
      {uiLabel(destination.startsWith('/app/patient/main-dashboard') ? "返回首页" : destination.startsWith('/app/patient/statistics') ? "返回我的康复数据" : destination === '/app/patient/todos' ? "返回待办" : destination.startsWith('/app/rehab-progress') ? "返回康复进度" : "返回我的方案")}
    </Button><Button startIcon={<Refresh />} disabled={loading} onClick={() => setReload(value => value + 1)}>{uiLabel("刷新方案")}</Button></Stack>}
    {loading && <CircularProgress size={24} aria-label={uiLabel("正在加载方案")} />}
    {error && <Alert severity="error" action={<Button onClick={() => setReload(value => value + 1)}>{uiLabel("重试")}</Button>}>{error}</Alert>}
    <Stack spacing={2} sx={{display: journal ? "none" : "flex"}}>
    {reviewPlanId && (outstandingError || targetError) && <Alert severity="warning" action={<Button onClick={() => setHistoryReload(value => value + 1)}>{uiLabel("重试")}</Button>}>
      {uiLabel("部分待补交的训练反馈暂时无法读取。")}
    </Alert>}
    {plan && supplementSaved && <Alert severity="success">{supplementSaved === 'pending' ? text('补充材料已保存，视频分析尚未关联。查看执行记录时会重试，无需重复提交。', 'Supplement saved. Video analysis will reconnect when you open the record. No need to resubmit.') : uiLabel('补充材料已提交，等待医护重新核验。')}</Alert>}
    {guided && <Paper variant="outlined" id={'feedback-' + guided.id} tabIndex={-1} sx={{ p: 2, scrollMarginTop: 96 }}>
      <Typography variant="h6">训练反馈</Typography>
      <Typography>{plan ? feedbackReference(guided, plan) : '历史训练 · 仅供查看'} · {guided.training_slot?.replace('T', ' ') || dateText(guided.performed_at)}</Typography>
      {!!guided.review_history?.length && guided.clinical_review?.status === 'return_for_supplement' && <Typography variant="body2">历史意见 · 已补交</Typography>}
      <FeedbackReview record={guided} />
    </Paper>}
    {plan && !supplementSaved && targetFeedbackId && resolvedTarget === targetFeedbackId && <Alert severity="info">
      {uiLabel("这条反馈当前没有待补交事项。")}
    </Alert>}
    {plan && outstandingFeedback.length > 0 && <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 }, borderColor: 'warning.main' }}>
      <Stack spacing={2}>
        <Typography component="h2" variant="h6">{uiLabel("待补充的训练反馈")}</Typography>
        {outstandingFeedback.map(record => <Box key={record.id} id={guided?.id === record.id ? undefined : 'feedback-' + record.id} tabIndex={-1} sx={{ scrollMarginTop: 96 }}>
          <Typography fontWeight={600}>{feedbackReference(record, plan)} · {dateText(record.performed_at)}</Typography>
          {record.clinical_review?.note && <Typography variant="body2">{record.clinical_review.note}</Typography>}
          <Button aria-expanded={openSupplements.includes(record.id)} onClick={() => {
            setVisitedSupplements(current => current.includes(record.id) ? current : [...current, record.id]);
            setOpenSupplements(current => current.includes(record.id) ? current.filter(id => id !== record.id) : [...current, record.id]);
          }}>
            {uiLabel(openSupplements.includes(record.id) ? '收起补交' : '填写补交')}
          </Button>
          {visitedSupplements.includes(record.id) && <Box sx={{ display: openSupplements.includes(record.id) ? 'block' : 'none' }}>
            <SupplementForm planId={plan.id} feedbackId={record.id} onSaved={pending => { setSupplementSaved(pending ? 'pending' : 'saved'); setHistoryReload(value => value + 1); }} />
          </Box>}
        </Box>)}
        {loadedPages.current * 20 < outstandingTotal && <Button disabled={outstandingLoading} onClick={loadMoreOutstanding}>
          {uiLabel(outstandingLoading ? '正在加载待补交…' : '加载更多待补交')}
        </Button>}
      </Stack>
    </Paper>}
    {plan && <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 } }}><PlanSummary key={plan.version_id} plan={plan} history={recent}
      onFeedbackSaved={() => { if (plan.training_today) setReload(value => value + 1); setHistoryPage(0); setHistoryReload(value => value + 1); }}
      onUnavailable={() => { setPlan(null); setHistory([]); setError(uiLabel("当前无权查看该方案或方案已撤回，请刷新确认。")); }} /></Paper>}
    {plan && <PatientCycles key={plan.id} planId={plan.id} />}
    </Stack>
    {journal && plan && <Paper id="execution-history" tabIndex={-1} variant="outlined" sx={{ scrollMarginTop:96, p: { xs: 2, sm: 3 } }}><Stack spacing={2}>
      <WorkspaceHeading mb={0} title={uiLabel("执行记录")} />
      <Typography color="text.secondary">{plan.content.name}</Typography>
      {week && <Box sx={{bgcolor:'action.hover', p:2, borderRadius:'var(--radius-inset)'}}>
        <Typography fontWeight={700}>本周记录 {week.records} 条 · 完成 {week.completed} 条</Typography>
        <Typography variant="body2">训练 {week.training_days} 天（含部分完成）</Typography>
      </Box>}
      <Stack direction={{xs:'column', sm:'row'}} spacing={2}>
        <TextField type="date" size="small" label="执行日期（北京时间）" InputLabelProps={{shrink:true}}
          value={day} onChange={e=>{setDay(e.target.value); setHistoryPage(0);}} />
        <TextField select size="small" sx={{minWidth:130}} label="项目类型" value={category || 'all'}
          onChange={e=>{setCategory(e.target.value === 'all' ? '' : e.target.value); setHistoryPage(0);}}>
          <MenuItem value="all">全部类型</MenuItem>
          {(['exercise','diet','medication','psychology'] as const).map(type=><MenuItem key={type} value={type}>{uiLabel(categories[type])}</MenuItem>)}
        </TextField>
        {(day || category) && <Button onClick={()=>{setDay('');setCategory('');setHistoryPage(0);}}>清除筛选</Button>}
      </Stack>
      {historyError && <Alert severity="error" action={<Button onClick={()=>setHistoryReload(v=>v+1)}>重试</Button>}>{historyError}</Alert>}
      {historyLoading && <CircularProgress size={20} aria-label={uiLabel("正在加载反馈")} />}
      {!historyLoading && !historyError && history.length === 0 && <Typography color="text.secondary">{uiLabel("暂无符合条件的执行记录。")}</Typography>}
      {history.map(record => <Box key={record.id} id={record.id === targetFeedbackId || record.clinical_review?.status === 'return_for_supplement' ? undefined : 'feedback-' + record.id} tabIndex={-1} sx={{ scrollMarginTop: 96, borderLeft:3, borderColor:'primary.main', pl:2 }}>
        <Typography fontWeight={700} sx={{ overflowWrap: 'anywhere' }}>{feedbackReference(record, plan)}</Typography>
        {!record.medication_log && <Typography variant="body2">{dateText(record.performed_at)} · {record.execution_status === 'completed' ? uiLabel("已执行") : record.execution_status === 'partial' ? uiLabel("部分执行") : uiLabel("未执行")}</Typography>}
        <DietDiaryDetails meal={record.diet_log} />
        <MedicationDoseDetails dose={record.medication_log} />
        {record.feelings && <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{record.feelings}</Typography>}
        <JournalAttachments planId={plan.id} items={record.attachments} />
        {record.intervention_type === 'exercise' && record.execution_status !== 'not_done' && (record.attachments || []).some(item => item.content_type.startsWith('video/')) && (
          <PoseAnalysisCard planId={plan.id} feedbackId={record.id} compact />
        )}
        <FeedbackReview record={record} />
        {record.supplements?.map(supplement => <Box key={supplement.id} sx={{ mt: 1 }}><Typography variant="body2">{uiLabel("补充于")}{' '}{dateText(supplement.submitted_at)}：{supplement.note}</Typography><JournalAttachments planId={plan.id} items={supplement.attachments} /></Box>)}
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
