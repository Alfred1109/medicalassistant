import { PatientNavigation } from '../../components/common/PatientNavigation';
import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { readTrainingCycles } from '../../services/trainingCycles';
import { FactCheck, EditNote, Publish, FitnessCenter, Forum, TaskAlt, History, FolderShared, Assignment, Add, Refresh, ArrowBack, ChevronRight } from '@mui/icons-material';
import PatientDirectoryStart from '../../components/common/PatientDirectoryStart';
import { useDecision } from '../../hooks/useDecision';
import { matchesTrainingCycle, matchesTrainingReview } from '../../shared/contracts';
import EpisodeInbox from "./EpisodeInbox";
import Episode, { EpisodeFacts, readEpisode } from './Episode';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { taskReturn } from '../../utils/clinicalTasks';
import { planStage, trainingView, type PlanStage, careRouteState, careDestinations, scopedPlanContext, planReturn } from '../../utils/clinicalNavigation';
import { useInterface } from '../../interface/InterfaceProvider';
import { formatAppDate } from '../../utils/dateTime';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useBlocker, useLocation, useSearchParams, type BlockerFunction } from 'react-router-dom';
import { Drawer, Alert, Box, Button, Card, CardContent, Checkbox, Chip, CircularProgress, Dialog,
  DialogActions, DialogContent, DialogTitle, Divider, FormControlLabel, MenuItem, Paper, Stack,
  Tab, Tabs, TablePagination, TextField, Typography, useMediaQuery } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import TabScrollButton, { type TabScrollButtonProps } from '@mui/material/TabScrollButton';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import httpClient from '../../services/httpClient';
import { useScopedPatientOption, type PatientOption } from '../../hooks/usePatientOptions';
import PatientSelect from '../../components/common/PatientSelect';
import { useDraftExitGuard } from '../../components/Layout/DraftExitGuard';
import { rehabClinicalWorkbench as api, type ClinicalPlan, type ClinicalFeedback, type ContraindicationReport, type TrainingCycle,
  type DraftItem, type DraftState, type GenerationBasisPreview, type PublicationSignature, type SignatureDeclaration } from '../../services/rehabClinicalWorkbench';
import { contentForm, contentPayload, draftContentIssue, emptyContent, findingLines, interventionLabels, operationId, validateItems,
  nextOperationAttempt, workbenchError, type FormContent, type OperationAttempt } from '../../utils/rehabClinicalWorkbench';
import { ClinicalContentFields } from './ClinicalContentFields';
export { ClinicalContentFields } from './ClinicalContentFields';
import { FeedbackAttachments } from './PatientPlans';
import { PoseAnalysisCard } from '../../components/Rehab/PoseAnalysisCard';
import { DietDiaryDetails } from './DietDiaryFields';
import ExerciseRecommendation from '../../components/Rehabilitation/ExerciseRecommendation';
import type { Exercise } from '../../types/rehab';
import { doseTimes, MedicationDoseDetails, MedicationDoseTimesEditor } from './MedicationDose';
import PlanVersionHistoryDialog from '../../components/Rehabilitation/PlanVersionHistoryDialog';
import PatientSelfTaskCreateDialog from './PatientSelfTaskCreateDialog';
import ReviewedDraftRules from './ReviewedDraftRules';
import PlanCompletion from './PlanCompletion';
import ProgressOverview, { trainingReview } from './ProgressOverview';
import type { FeedbackOverview } from '../../services/rehabPublications';
import RehabReports, { RehabReportAction } from './RehabReports';
import { formIntegrationService, type PatientSelfTask } from '../../services/formIntegrationService';
import { patientQuestionnaireStatus, patientQuestionnaireTitle, validQuestionnaireTaskId } from '../../utils/patientSelfQuestionnaire';

type Actor = { id: string; role: string };

const StageScrollButton = React.forwardRef<HTMLButtonElement, TabScrollButtonProps>(function StageScrollButton(props, ref) {
  const { text } = useInterface();
  return <TabScrollButton {...props} ref={ref} role="button" tabIndex={props.disabled ? -1 : 0}
    aria-label={props.direction === 'left' ? text('显示上一环节', 'Show previous step') : text('显示下一环节', 'Show next step')} />;
});

// Progress can be a detour from any stage. Only restore the stage of the same plan.
function usePlanJourney(actor: Actor, patientId: string, planId: string | null, progress: boolean) {
  const { state } = useLocation();
  const [params] = useSearchParams();
  const previous = scopedPlanContext(actor, patientId, state?.planContext);
  const origin = progress && previous?.planId === planId ? previous : undefined;
  return careRouteState(actor, patientId, state?.patientDirectory, state?.returnTo, planId ? {
    planId,
    stage: progress ? origin?.stage ?? 'progress' : planStage(params.get('stage')),
    page: origin?.page ?? Number(params.get('page')),
    feedbackId: params.get('feedbackId') || undefined,
  } : undefined);
}
const editorSidebar = {
  p: 2, minWidth: 0, overflowY: 'auto',
  position: { md: 'sticky' },
  '--editor-top': 'calc(var(--top-bar, 64px) + var(--patient-tabs-height, 0px) + 16px)',
  top: { md: 'var(--editor-top)' },
  maxHeight: { md: 'calc(100dvh - var(--editor-top) - 16px)' },
  '@media (max-height: 30rem)': { position: 'static', maxHeight: 'none' },
};

const LIMIT = 20;
// Form inputs are local wall times. Use the same conversion as contentPayload.
const trainingBoundary = (value: string) => formatAppDate(value, 'zoned', {
  timeZone: 'Asia/Shanghai', invalid: '时间未识别',
}).replace(' UTC+08:00', '');

const dateText = (value: string) => {
  return formatAppDate(value, 'localeZh24', { empty: '时间未识别', invalid: '时间未识别', assumeUtc: true });
};

interface RehabPresetTemplate {
  key: string;
  label: string;
  content: Omit<FormContent, 'start_date' | 'end_date'>;
  items: DraftItem[];
}

const REHAB_PRESET_TEMPLATES: RehabPresetTemplate[] = [
  {
    key: 'renal_fitt_vp',
    label: '肾脏康复 FITT-VP 标准模板',
    content: {
      name: '肾脏康复 FITT-VP 综合运动处方',
      description: '基于 ACSM FITT-VP 原则（频率/强度/时间/类型/总量/进阶）制定的肾脏康复个体化运动处方。',
      goal: '每周累计 100–150 分钟中等强度活动（RPE 11–13），安全提升心肺耐力与肌力，每 2–4 周评估进阶。',
      frequency: '每周 3–5 次（每次 20–30 min，可拆分）',
      patient_instructions: '运动保持 RPE 11–13（稍费力、可以说话）；若出现胸闷、头晕、心悸或明显乏力请立即减量或暂停并联系医护。',
    },
    items: [
      {
        intervention_type: 'exercise',
        name: '有氧步行 / 功率踏车',
        description: '中等强度有氧耐力训练，可根据耐受情况分段完成。',
        schedule: {
          exercise_modality: '有氧',
          days_per_week: 4,
          duration_minutes: 25,
          intensity: '中等强度，RPE 11–13（稍费力，可以说话）',
          frequency: '每周 3–5 次',
        },
        course: {
          duration_days: 28,
          phase: '适应期',
          progression_rule: '每 2–4 周评估，小幅增加时长或强度，出现不适回落',
        },
        execution_requirements: ['每次 20–30 min（可拆分为 2 段完成）', '每周累计 100–150 min 中等强度活动'],
        patient_instructions: '热身与整理各 3–5 分钟，保持呼吸均匀。',
      },
      {
        intervention_type: 'exercise',
        name: '低负荷抗阻训练',
        description: '大肌群低负荷抗阻练习，维持肌肉力量与日常功能。',
        schedule: {
          exercise_modality: '抗阻',
          days_per_week: 2,
          sets: 2,
          reps: 12,
          duration_minutes: 15,
          intensity: '低至中等负荷，RPE 11–13（不憋气）',
          frequency: '每周 2–3 次',
        },
        course: {
          duration_days: 28,
          phase: '适应期',
          progression_rule: '每 2–4 周评估，先加次数再小幅加负荷，出现不适回落',
        },
        execution_requirements: ['避免 Valsalva 憋气动作，发力时呼气', '大肌群为主，组间休息 60–90 秒'],
      },
    ],
  },
  {
    key: 'orthopedic',
    label: '骨科术后基础康复模板',
    content: {
      name: '骨科术后基础康复方案',
      description: '适用于骨科术后早期关节活动度恢复与基础肌力维持。',
      goal: '逐步恢复患侧关节活动度，预防肌肉萎缩与关节僵硬，安全过渡至日常活动。',
      frequency: '每日 2 次，每次 15–20 分钟',
      patient_instructions: '训练前做好热身，如出现明显锐痛、关节肿胀加重或头晕请立即停止并联系医护。',
    },
    items: [
      {
        intervention_type: 'exercise',
        name: '关节被动/主动活动度训练',
        description: '在无痛或微痛范围内缓慢完成关节屈伸练习。',
        schedule: { sets: 3, reps: 10, duration_minutes: 10 },
        execution_requirements: ['动作缓慢平稳，切忌暴力牵拉', '配合均匀呼吸，不要憋气'],
        patient_instructions: '以次日不引起持续疼痛为准。',
      },
      {
        intervention_type: 'exercise',
        name: '等长肌力收缩练习',
        description: '保持关节位置不动，缓慢收紧目标肌群 5 秒后放松。',
        schedule: { sets: 3, reps: 12, duration_minutes: 10 },
        execution_requirements: ['每次收缩维持 5 秒，放松 5 秒'],
      },
      {
        intervention_type: 'physiotherapy',
        name: '术后局部冰敷与护具护理',
        description: '训练后如局部微热可冰敷 10–15 分钟，注意隔毛巾避免冻伤皮肤；按医嘱佩戴护具。',
      },
    ],
  },
  {
    key: 'cardiopulmonary',
    label: '心肺功能恢复模板',
    content: {
      name: '心肺功能循序恢复方案',
      description: '以低至中等强度有氧训练与呼吸训练为核心，改善心肺耐力。',
      goal: '提升静息与活动耐受度，稳定血压心率波动，改善气短乏力症状。',
      frequency: '每周 5 天，每次 20–30 分钟',
      patient_instructions: '训练前后请配合手表采集心率/血压；若出现胸闷、心悸或呼吸困难请立即休息。',
    },
    items: [
      {
        intervention_type: 'exercise',
        name: '缩唇腹式呼吸训练',
        description: '鼻吸气 2–3 秒，缩唇缓慢呼气 4–6 秒。',
        schedule: { sets: 3, reps: 8, duration_minutes: 10 },
        execution_requirements: ['保持肩颈放松，避免过度换气'],
      },
      {
        intervention_type: 'exercise',
        name: '低强度室内步行/踏步',
        description: '保持可正常说话的步速进行有氧活动。',
        schedule: { sets: 1, reps: 1, duration_minutes: 20 },
        execution_requirements: ['佩戴监测手表，出现胸闷或头晕立即停下'],
      },
      {
        intervention_type: 'monitoring',
        name: '训练前后心率与血压监测',
        description: '使用手表采集静息与运动后心率血压，记录主观劳累感；如出现胸闷头晕请立即休息。',
      },
    ],
  },
  {
    key: 'chronic',
    label: '慢病居家运动与监测模板',
    content: {
      name: '慢病居家综合康复方案',
      description: '结合规律低强度运动、日常状态打卡与健康宣教，建立长期居家管理习惯。',
      goal: '维持规律运动习惯，稳定日常血压/睡眠/情绪指标，减少急性波动风险。',
      frequency: '每日 1 次，每次 20 分钟',
      patient_instructions: '按时服药并在日常记录中反馈疼痛、睡眠与心情变化，按期完成随访。',
    },
    items: [
      {
        intervention_type: 'exercise',
        name: '全身柔和拉伸与平衡练习',
        description: '扶稳椅背或墙面进行下肢站立平衡与肩背拉伸。',
        schedule: { sets: 2, reps: 10, duration_minutes: 15 },
        execution_requirements: ['周围保持防滑整洁，必要时扶稳支撑物'],
      },
      {
        intervention_type: 'education',
        name: '居家作息与健康宣教学习',
        description: '前往健康课堂学习慢病居家管理课程，保持规律睡眠与清淡饮食。',
      },
    ],
  },
];


function safeGuidanceVideo(url?: string | null): string {
  const value = url?.trim() || '';
  return /^(https?:\/\/\S+|\/api\/rehabilitation\/exercises\/media\/[a-f\d]{32}\.(mp4|webm))$/i.test(value) ? value : '';
}

function safeGuidanceImage(url?: string | null): string {
  const value = url?.trim() || '';
  return /^(https?:\/\/\S+|\/api\/rehabilitation\/exercises\/media\/[a-f\d]{32}\.(jpg|jpeg|png|webp))$/i.test(value) ? value : '';
}

function InterventionEditor({ item, index, disabled, isDoctor, change, remove, library, questionnaireTasks, questionnaireTasksLoading, onCreateQuestionnaire, onVideoUploading }: {
  item: DraftItem; index: number; disabled: boolean; isDoctor: boolean; change: (next: DraftItem) => void; remove: () => void;
  library: { id: string; name: string; video_url: string }[];
  questionnaireTasks: PatientSelfTask[]; questionnaireTasksLoading: boolean; onCreateQuestionnaire: (index: number) => void;
  onVideoUploading: (uploading: boolean) => void;
}) {
  const { label: uiLabel } = useInterface();
  const [slot, setSlot] = useState('');
  const slots = item.training_slots ?? [];
  const [videoError, setVideoError] = useState('');
  const [videoUploading, setVideoUploading] = useState(false);
  const [imageError, setImageError] = useState('');
  const [imageUploading, setImageUploading] = useState(false);
  const video = safeGuidanceVideo(item.guidance_video_url);
  const images = (item.guidance_image_urls || []).map(safeGuidanceImage).filter(Boolean);
  const lines = (value?: string[] | null) => (value || []).join('\n');
  const parseLines = (value: string) => value.split('\n').map(line => line.trim()).filter(Boolean);
  const labels: Record<string, string> = { drug_ref: '药品', dosage: '用量', frequency: '频率', route: '给药方式',
    daily_dose_times: '每日计划用药时点（北京时间）',
    monitoring: '监测要求', meal_structure_ref: '膳食安排', energy_target: '能量目标', nutrient_targets: '营养目标',
    food_restrictions: '食物限制', modality_ref: '干预方式', session_plan: '会话安排', instrument_refs: '量表',
    value: '数值', unit: '单位', text: '说明' };
  const detail = (value: unknown): string => value === null || value === undefined ? '' : Array.isArray(value) ?
    value.map(detail).filter(Boolean).join('；') : typeof value === 'object' ? Object.entries(value as Record<string, unknown>)
      .filter(([, itemValue]) => detail(itemValue)).map(([key, itemValue]) => `${labels[key] || key}：${detail(itemValue)}`).join('；') : String(value);
  if (item.intervention_type === 'questionnaire') {
    const selected = questionnaireTasks.find(task => task.id === item.questionnaire_task_id);
    const currentTaskId = validQuestionnaireTaskId(item.questionnaire_task_id || '') ? item.questionnaire_task_id! : '';
    return <Paper variant="outlined" sx={{ p: 2 }}><Stack spacing={1.5}>
      <Stack direction="row" justifyContent="space-between" alignItems="center">
        <Typography variant="subtitle1">{uiLabel("患者自填问卷")}{' '}{index + 1}</Typography>
        <Button color="error" disabled={disabled} onClick={remove}>{uiLabel("移除此项")}</Button>
      </Stack>
      <TextField label={uiLabel("处方中显示名称")} required value={item.name} disabled={disabled} inputProps={{ maxLength: 200 }}
        onChange={event => change({ ...item, name: event.target.value })} />
      <TextField label={uiLabel("问卷说明（选填）")} multiline minRows={2} value={item.description || ''} disabled={disabled}
        inputProps={{ maxLength: 2000 }} onChange={event => change({ ...item, description: event.target.value })} />
      <TextField select label={uiLabel("患者自填问卷任务")} required value={currentTaskId} disabled={disabled || questionnaireTasksLoading}
        onChange={event => {
          const task = questionnaireTasks.find(entry => entry.id === event.target.value);
          change({ ...item, questionnaire_task_id: event.target.value,
            questionnaire_status: task?.status || item.questionnaire_status,
            name: task ? patientQuestionnaireTitle(task) : item.name });
        }}>
        {currentTaskId && !selected && <MenuItem value={currentTaskId}>{`历史任务 ${currentTaskId} · ${patientQuestionnaireStatus[item.questionnaire_status || ''] || item.questionnaire_status || '历史状态'}`}</MenuItem>}
        {questionnaireTasks.map(task => <MenuItem key={task.id} value={task.id}>
          {patientQuestionnaireTitle(task)} · {uiLabel(patientQuestionnaireStatus[task.status] || task.status)} · {task.id}
        </MenuItem>)}
      </TextField>
      <Box><Button size="small" disabled={disabled} onClick={() => onCreateQuestionnaire(index)}>{uiLabel("为此患者新建自填问卷任务")}</Button></Box>
      {!questionnaireTasks.length && !questionnaireTasksLoading && <Alert severity="info">{uiLabel("当前患者暂无可选择的自填问卷任务。可在上方新建。")}</Alert>}
      <TextField select label={uiLabel("放入训练阶段（选填）")} value={item.questionnaire_phase || ''} disabled={disabled}
        onChange={event => change({ ...item, questionnaire_phase: (event.target.value || null) as DraftItem['questionnaire_phase'] })}>
        <MenuItem value="">{uiLabel("独立问卷")}</MenuItem><MenuItem value="before_training">{uiLabel("训练前填写")}</MenuItem><MenuItem value="after_training">{uiLabel("训练后填写")}</MenuItem>
      </TextField>
      {selected && <Typography variant="caption" color="text.secondary">{uiLabel("任务状态：")}{uiLabel(patientQuestionnaireStatus[selected.status] || selected.status)}</Typography>}
    </Stack></Paper>;
  }
  return <Paper variant="outlined" sx={{ p: 2 }}>
    <Stack spacing={1.5}>
      <Stack direction="row" justifyContent="space-between" alignItems="center">
        <Typography variant="subtitle1">{interventionLabels[item.intervention_type]}{uiLabel("干预")}{' '}{index + 1}</Typography>
        <Button color="error" disabled={disabled} onClick={remove}>{uiLabel("移除此项")}</Button>
      </Stack>
      <TextField label={uiLabel("干预名称")} required value={item.name} disabled={disabled} inputProps={{ maxLength: 200 }}
        onChange={event => change({ ...item, name: event.target.value })} />
      <TextField label={uiLabel("具体内容")} multiline minRows={2} value={item.description || ''} disabled={disabled}
        inputProps={{ maxLength: 5000 }} onChange={event => change({ ...item, description: event.target.value })} />
      {([['饮食详细要求', item.diet_fields], ['用药详细要求', item.medication_fields], ['心理详细要求', item.psychology_fields]] as const)
        .filter(([, value]) => detail(value)).map(([label, value]) => <Alert key={label} severity="info">
          <Typography variant="body2">{label}：{detail(value)}</Typography>
          <Typography variant="caption">{uiLabel("以上已记录要求将随草稿保留；请核对其与具体内容是否一致。")}</Typography>
        </Alert>)}
      <TextField label={uiLabel("执行频率或安排（选填）")} value={String(item.schedule?.frequency || '')} disabled={disabled}
        onChange={event => change({ ...item, schedule: { ...item.schedule, frequency: event.target.value } })} />
      <TextField label={uiLabel("执行时段（选填）")} value={String(item.schedule?.time_of_day || '')} disabled={disabled}
        onChange={event => change({ ...item, schedule: { ...item.schedule, time_of_day: event.target.value } })} />
      {isDoctor && item.intervention_type === 'medication' && <MedicationDoseTimesEditor
        times={doseTimes(item.medication_fields?.daily_dose_times)} disabled={disabled} onChange={times => {
          const medicationFields = { ...item.medication_fields };
          if (times.length) medicationFields.daily_dose_times = times;
          else delete medicationFields.daily_dose_times;
          change({ ...item, medication_fields: Object.keys(medicationFields).length ? medicationFields : null });
        }} />}
      {item.intervention_type === 'exercise' && <Stack spacing={1.25} sx={{ p: 1.5, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover' }}>
        <Typography variant="subtitle2" color="primary">ACSM FITT-VP 运动处方要素</Typography>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <TextField select label="运动类型 Type（选填）" value={String(item.schedule?.exercise_modality || '')} disabled={disabled}
            sx={{ minWidth: 160 }}
            onChange={event => change({ ...item, schedule: { ...item.schedule, exercise_modality: event.target.value || null } })}>
            <MenuItem value="">未指定</MenuItem>
            {['有氧', '抗阻', '平衡', '柔韧性', '综合'].map(modality => (
              <MenuItem key={modality} value={modality}>{modality}</MenuItem>
            ))}
          </TextField>
          <TextField fullWidth label="运动强度 Intensity（选填，如 RPE 11–13 / 心率区间）"
            value={String(item.schedule?.intensity || '')} disabled={disabled} inputProps={{ maxLength: 200 }}
            onChange={event => change({ ...item, schedule: { ...item.schedule, intensity: event.target.value || null } })} />
        </Stack>
        <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap>
          {['低强度（RPE 9–10，轻松）', '中等强度（RPE 11–13，稍费力可说话）', '较高强度（RPE 14–15，微喘）'].map(preset => (
            <Chip key={preset} size="small" variant="outlined" label={preset} disabled={disabled}
              onClick={() => change({ ...item, schedule: { ...item.schedule, intensity: preset } })} />
          ))}
        </Stack>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          {(['days_per_week', 'sets', 'reps', 'duration_minutes'] as const).map((key, position) => <TextField key={key}
            label={['每周天数 F（选填）', '组数（选填）', '每组次数（选填）', '单次时长分钟 T（选填）'][position]} type="number"
            value={item.schedule?.[key] ?? (key === 'reps' ? item.schedule?.repetitions : undefined) ?? ''} disabled={disabled} inputProps={{ min: 0, step: 1 }}
            onChange={event => { const schedule = { ...item.schedule, [key]: event.target.value === '' ? null : Number(event.target.value) };
              if (key === 'reps') delete schedule.repetitions;
              change({ ...item, schedule }); }} />)}
        </Stack>
        {(() => {
          const days = Number(item.schedule?.days_per_week || 0);
          const dur = Number(item.schedule?.duration_minutes || 0);
          const sets = Number(item.schedule?.sets || 0);
          const reps = Number(item.schedule?.reps ?? item.schedule?.repetitions ?? 0);
          const parts: string[] = [];
          if (days > 0 && dur > 0) parts.push(`周累计时长 ${days * dur} 分钟/周`);
          if (sets > 0 && reps > 0) parts.push(`单次抗阻总量 ${sets} 组 × ${reps} 次 = ${sets * reps} 次`);
          return parts.length > 0 ? (
            <Typography variant="caption" color="text.secondary">
              预计运动总量 Volume（自动计算）：{parts.join(' · ')}
            </Typography>
          ) : null;
        })()}
      </Stack>}
      <Typography variant="body2">{uiLabel("疗程与进阶 P（选填，发布后随处方展示给患者）")}</Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
        {(['duration_days', 'sessions_total'] as const).map((key, position) => <TextField key={key}
          label={['疗程天数（选填）', '疗程总次数（选填）'][position]} type="number" value={item.course?.[key] ?? ''}
          disabled={disabled} inputProps={{ min: 0, step: 1 }}
          onChange={event => change({ ...item, course: { ...item.course, [key]: event.target.value === '' ? null : Number(event.target.value) } })} />)}
        <TextField select label="进阶阶段 Progression（选填）" value={item.course?.phase || ''} disabled={disabled}
          sx={{ minWidth: 160 }}
          onChange={event => change({ ...item, course: { ...item.course, phase: event.target.value || null } })}>
          <MenuItem value="">未指定</MenuItem>
          {['适应期', '提高期', '稳定期'].map(phase => (
            <MenuItem key={phase} value={phase}>{phase}</MenuItem>
          ))}
        </TextField>
      </Stack>
      <TextField label={uiLabel("进阶规则 Progression（选填，如：每 2–4 周评估，小幅增加时长/强度，不适回落）")}
        value={item.course?.progression_rule || ''} disabled={disabled} inputProps={{ maxLength: 500 }}
        onChange={event => change({ ...item, course: { ...item.course, progression_rule: event.target.value || null } })} />
      <TextField label={uiLabel("疗程说明（选填）")} value={item.course?.note || ''} disabled={disabled}
        inputProps={{ maxLength: 2000 }} onChange={event => change({ ...item, course: { ...item.course, note: event.target.value } })} />
      {item.intervention_type === 'exercise' && (isDoctor || item.training_slots) && <Stack spacing={1}>
        <Typography variant="subtitle2">定时训练（北京时间）</Typography>
        {isDoctor && <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <TextField type="datetime-local" size="small" label="训练日期和时间" InputLabelProps={{ shrink: true }}
            disabled={disabled} value={slot} onChange={event => setSlot(event.target.value)} />
          <Button variant="outlined" disabled={disabled || !slot || slots.includes(slot) || slots.length >= 366}
            onClick={() => { change({ ...item, training_slots: [...slots, slot].sort() }); setSlot(''); }}>添加场次</Button>
        </Stack>}
        <Typography variant="caption" color="text.secondary">
          {slots.includes(slot) ? '这个时间已添加。' : '每个场次生成一次训练待办。启用后，请为所有运动项目安排时间并填写执行说明。'}
        </Typography>
        <Stack direction="row" flexWrap="wrap" gap={1}>
          {slots.map(time => <Chip key={time} label={time.replace('T', ' ')}
            onDelete={disabled || !isDoctor ? undefined : () => change({ ...item, training_slots: slots.filter(t => t !== time) })} />)}
        </Stack>
        {item.training_slots && !slots.length && isDoctor && <Button disabled={disabled}
          onClick={() => change({ ...item, training_slots: undefined })}>取消本项定时安排</Button>}
      </Stack>}
      <TextField label={uiLabel("执行要求（选填，每行一条）")} multiline minRows={2} value={lines(item.execution_requirements)}
        disabled={disabled} onChange={event => change({ ...item, execution_requirements: parseLines(event.target.value) })} />
      <TextField label={uiLabel("适用条件（选填，每行一条）")} multiline minRows={2} value={lines(item.applicability_conditions)}
        disabled={disabled} onChange={event => change({ ...item, applicability_conditions: parseLines(event.target.value) })} />
      <TextField label={uiLabel("禁忌与注意事项（选填，每行一条）")} multiline minRows={2} value={lines(item.contraindications)}
        disabled={disabled} onChange={event => change({ ...item, contraindications: parseLines(event.target.value) })} />
      <TextField label={uiLabel("给患者的执行说明（选填）")} multiline minRows={2} value={item.patient_instructions || ''} disabled={disabled}
        inputProps={{ maxLength: 5000 }} onChange={event => change({ ...item, patient_instructions: event.target.value })} />
      <Typography variant="body2">{uiLabel("指导动作视频（选填，只属于本项任务，发布后随这项任务给患者看）")}</Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
        <Button component="label" disabled={disabled}>{uiLabel("上传本项视频")}{' '}<input hidden type="file" disabled={disabled} accept="video/mp4,video/webm" onChange={async event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            setVideoError('');
            setVideoUploading(true);
            onVideoUploading(true);
            const body = new FormData();
            body.append('file', file);
            try {
              const { data } = await httpClient.post<{ url?: string }>('/rehabilitation/exercises/media', body, { headers: { 'Content-Type': 'multipart/form-data' } });
              if (!safeGuidanceVideo(data.url)) { setVideoError('视频没有保存。'); return; }
              change({ ...item, guidance_video_url: data.url });
            } catch { setVideoError('视频没有上传。'); }
            finally { setVideoUploading(false); onVideoUploading(false); }
          }} />
        </Button>
        <TextField select size="small" label={uiLabel("或选用运动库里的动作视频")} disabled={disabled} sx={{ minWidth: { xs: 0, sm: 240 } }}
          value={library.some(entry => entry.video_url === video) ? video : ''}
          onChange={event => change({ ...item, guidance_video_url: event.target.value || null })}>
          <MenuItem value="">{uiLabel("不从运动库选择")}</MenuItem>
          {library.map(entry => <MenuItem key={entry.id} value={entry.video_url}>{entry.name}</MenuItem>)}
        </TextField>
        {video && <Button color="error" disabled={disabled} onClick={() => change({ ...item, guidance_video_url: null })}>{uiLabel("移除本项视频")}</Button>}
      </Stack>
      {videoUploading && <Typography role="status" color="text.secondary">{uiLabel('视频正在上传，请稍候。')}</Typography>}
      {videoError && <Alert severity="error">{videoError}</Alert>}
      {video && <video src={video} controls style={{ width: '100%', maxHeight: 280 }} />}
      <Typography variant="body2">{uiLabel("指导图片 / 图文宣教（选填，最多 9 张，发布后随这项任务给患者看）")}</Typography>
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
        <Button component="label" variant="outlined" size="small" disabled={disabled || images.length >= 9 || imageUploading}>
          {uiLabel("上传指导图片")}
          <input hidden type="file" multiple disabled={disabled || images.length >= 9 || imageUploading}
            accept="image/jpeg,image/png,image/webp" onChange={async event => {
              const files = Array.from(event.target.files || []).slice(0, Math.max(0, 9 - images.length));
              event.target.value = '';
              if (!files.length) return;
              setImageError('');
              setImageUploading(true);
              const uploaded: string[] = [];
              try {
                for (const file of files) {
                  const body = new FormData();
                  body.append('file', file);
                  const { data } = await httpClient.post<{ url?: string }>('/rehabilitation/exercises/media', body, { headers: { 'Content-Type': 'multipart/form-data' } });
                  const validUrl = safeGuidanceImage(data.url);
                  if (!validUrl) { setImageError('部分图片未能保存。'); continue; }
                  uploaded.push(validUrl);
                }
                if (uploaded.length) {
                  change({ ...item, guidance_image_urls: [...images, ...uploaded].slice(0, 9) });
                }
              } catch { setImageError('图片上传失败，请重试。'); }
              finally { setImageUploading(false); }
            }} />
        </Button>
        {images.length > 0 && <Typography variant="caption" color="text.secondary">{images.length} / 9 张</Typography>}
      </Stack>
      {imageUploading && <Typography role="status" color="text.secondary">{uiLabel('图片正在上传，请稍候。')}</Typography>}
      {imageError && <Alert severity="error">{imageError}</Alert>}
      {images.length > 0 && <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
        {images.map((imgUrl, imgIndex) => (
          <Box key={`${imgUrl}-${imgIndex}`} sx={{ position: 'relative', width: 112 }}>
            <img src={imgUrl} alt={`指导图 ${imgIndex + 1}`} style={{ width: '100%', height: 84, objectFit: 'cover', borderRadius: 12, display: 'block' }} />
            <Button size="small" color="error" disabled={disabled} sx={{ mt: 0.25, px: 0.5, minWidth: 0 }}
              onClick={() => {
                const next = images.filter((_, idx) => idx !== imgIndex);
                change({ ...item, guidance_image_urls: next.length ? next : null });
              }}>{uiLabel("移除")}</Button>
          </Box>
        ))}
      </Stack>}
    </Stack>
  </Paper>;
}

// T72 禁忌规则核对结果（warn 提示、block 阻断）
function ContraindicationNotice({ report }: { report: ContraindicationReport | null | undefined }) {
  const { label: uiLabel } = useInterface();
  const lines = findingLines(report);
  if (!lines.length) return null;
  const blocked = (report?.blocks || []).length > 0;
  return <Alert severity={blocked ? 'error' : 'warning'}>
    <Typography variant="body2">{blocked
      ? '禁忌规则核对存在阻断项，发布将被系统拒绝；请调整处方后重试。'
      : '禁忌规则核对产生以下提示，请核实后再发布。'}{uiLabel("（以下为当前启用的核对规则）")}</Typography>
    {lines.map(line => <Typography key={line} variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{line}</Typography>)}
  </Alert>;
}

// T72 发布签署记录（医护侧展示；患者视图不受影响）
function SignatureRecord({ signature }: { signature: PublicationSignature }) {
  const { label: uiLabel } = useInterface();
  return <Paper variant="outlined" sx={{ p: 2 }}>
    <Typography variant="subtitle2">{uiLabel("发布签署记录")}</Typography>
    <Typography variant="body2">{uiLabel("签署人：")}{signature.signed_by}{signature.signed_by_role ? `（${signature.signed_by_role}）` : ''} {uiLabel("· 签署时间：")}{dateText(signature.signed_at)}</Typography>
    {signature.declaration && <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {uiLabel("签署声明")}{signature.declaration_status ? `（${signature.declaration_status}）` : ''}：{signature.declaration}</Typography>}
    {signature.medication_reconciled && <Typography variant="body2">{uiLabel('签署医生已核对当前处方、过敏史和用药执行安排。')}</Typography>}
    <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{uiLabel("内容快照哈希：")}{signature.snapshot_hash}</Typography>
  </Paper>;
}

const cycleNoteKey = (cycle: TrainingCycle) => cycle.id + ':' + cycle.revision;

function TrainingCycles({ compact, planId, patientId, role, refreshToken, onReviewState, readOnly = false }: {
  compact?: boolean; planId: string; patientId: string; role: string; refreshToken: number; readOnly?: boolean; onReviewState: (state: ReviewState) => void;
}) {
  const { label: uiLabel } = useInterface();
  const [cycles, setCycles] = useState<TrainingCycle[]>([]);
  const [cycleTotal, setCycleTotal] = useState(0);
  const [loadingMoreCycles, setLoadingMoreCycles] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState(false);
  const [title, setTitle] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [editingCycle, setEditingCycle] = useState<TrainingCycle | null>(null);
  const [note, setNote] = useState<Record<string, string>>({});
  const [formOpen, setFormOpen] = useState(false);
  const cycleFormChanged =
    title !== (editingCycle?.title ?? '') || start !== (editingCycle?.start_date ?? '') || end !== (editingCycle?.end_date ?? '');
  const hasAcceptanceNote = cycles.some(cycle => cycle.status === 'open' && note[cycleNoteKey(cycle)]?.trim());
  useReviewState(onReviewState, pending, cycleFormChanged || hasAcceptanceNote);
  const cycleAttempt = useRef<OperationAttempt | null>(null);
  const cycleGeneration = useRef(0);
  useEffect(() => {
    const generation = ++cycleGeneration.current;
    const controller = new AbortController();
    setLoading(true); setLoadingMoreCycles(false); setError('');
    readTrainingCycles(async skip => {
      const { data } = await api.trainingCycles(planId, controller.signal, skip);
      if (!data || !Array.isArray(data.items) || data.items.some(item => item.plan_id !== planId)) throw new Error('训练周期数据格式异常');
      return data;
    }).then(result => {
      if (controller.signal.aborted || generation !== cycleGeneration.current) return;
      setCycles(result.items); setCycleTotal(result.total);
    }).catch(failure => { if (!controller.signal.aborted) setError(workbenchError(failure, '训练周期加载失败，请重试。')); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); cycleGeneration.current += 1; };
  }, [planId, reload, refreshToken]);
  const loadMoreCycles = async () => {
    if (loading || loadingMoreCycles || pending || cycles.length >= cycleTotal) return;
    const generation = cycleGeneration.current;
    setLoadingMoreCycles(true); setError('');
    try {
      const result = await readTrainingCycles(async skip => {
        const { data } = await api.trainingCycles(planId, undefined, skip);
        if (data.items.some(item => item.plan_id !== planId)) throw new Error('训练周期数据格式异常');
        return data;
      }, cycles, cycleTotal);
      if (generation === cycleGeneration.current) { setCycles(result.items); setCycleTotal(result.total); }
    } catch (failure) { if (generation === cycleGeneration.current) setError(workbenchError(failure, '训练周期加载失败，请重新读取。')); }
    finally { if (generation === cycleGeneration.current) setLoadingMoreCycles(false); }
  };
  const create = async () => {
    if (!title.trim() || !start || !end || end < start) { setError('请填写周期名称和有效的起止日期。'); return; }
    setPending(true); setError('');
    try {
      const body = { title: title.trim(), start_date: start, end_date: end };
      cycleAttempt.current = nextOperationAttempt(cycleAttempt.current, 'training-cycle:create', body);
      const { data } = await api.createTrainingCycle(planId, { request_id: cycleAttempt.current.id, ...body });
      if (!matchesTrainingCycle(data?.cycle, planId, null, body)) {
        setError('无法核实周期回执，请重新读取训练周期。');
        return;
      }
      cycleAttempt.current = null;
      setFormOpen(false); setTitle(''); setStart(''); setEnd(''); setReload(value => value + 1);
    } catch (failure) { setError(workbenchError(failure, '训练周期创建失败，请检查日期是否与已有周期重叠。')); }
    finally { setPending(false); }
  };
  const update = async () => {
    if (!editingCycle || !title.trim() || !start || !end || end < start) { setError('请填写周期名称和有效的起止日期。'); return; }
    setPending(true); setError('');
    try {
      const body = { expected_revision: editingCycle.revision, title: title.trim(), start_date: start, end_date: end };
      cycleAttempt.current = nextOperationAttempt(cycleAttempt.current, `training-cycle:update:${editingCycle.id}`, body);
      const { data } = await api.updateTrainingCycle(planId, editingCycle.id, { request_id: cycleAttempt.current.id, ...body });
      if (!matchesTrainingCycle(data?.cycle, planId, editingCycle.id, body)) {
        setError('无法核实周期回执，请重新读取训练周期。');
        return;
      }
      cycleAttempt.current = null;
      setEditingCycle(null); setFormOpen(false); setTitle(''); setStart(''); setEnd(''); setReload(value => value + 1);
    } catch (failure) { setError(workbenchError(failure, '训练周期未更新。开始后的周期或已有训练反馈的周期不能调整。')); }
    finally { setPending(false); }
  };
  const accept = async (cycle: TrainingCycle) => {
    const acceptanceNote = (note[cycleNoteKey(cycle)] || '').trim();
    if (!acceptanceNote) { setError('请填写本周期验收记录。'); return; }
    setPending(true); setError('');
    try {
      const body = { expected_revision: cycle.revision, note: acceptanceNote };
      cycleAttempt.current = nextOperationAttempt(cycleAttempt.current, `training-cycle:accept:${cycle.id}`, body);
      const { data } = await api.acceptTrainingCycle(planId, cycle.id, { request_id: cycleAttempt.current.id, ...body });
      if (!matchesTrainingCycle(data?.cycle, planId, cycle.id, body)) {
        setError('无法核实周期回执，请重新读取训练周期。');
        return;
      }
      cycleAttempt.current = null;
      setNote(value => ({ ...value, [cycleNoteKey(cycle)]: '' })); setReload(value => value + 1);
    } catch (failure) { setError(workbenchError(failure, '周期验收未完成，请核对视频核验状态和周期日期后重试。')); }
    finally { setPending(false); }
  };
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const form = <>
    <TextField label={uiLabel("周期名称")} value={title} disabled={pending} inputProps={{ maxLength: 120 }} onChange={event => { cycleAttempt.current = null; setTitle(event.target.value); }} />
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
      <TextField label={uiLabel("开始日期")} type="date" value={start} disabled={pending} InputLabelProps={{ shrink: true }} onChange={event => { cycleAttempt.current = null; setStart(event.target.value); }} />
      <TextField label={uiLabel("结束日期")} type="date" value={end} disabled={pending} InputLabelProps={{ shrink: true }} onChange={event => { cycleAttempt.current = null; setEnd(event.target.value); }} />
    </Stack>
    <Box><Button variant="outlined" disabled={pending || !title.trim() || !start || !end || end < start}
      onClick={editingCycle ? update : create}>{editingCycle ? '保存周期调整' : '保存训练周期'}</Button>
      {editingCycle && <Button disabled={pending} onClick={() => { cycleAttempt.current = null; setEditingCycle(null); setFormOpen(false); setTitle(''); setStart(''); setEnd(''); }}>{uiLabel("取消调整")}</Button>}</Box></>;
  return <Paper variant="outlined" sx={{ p: compact ? 0 : 2, ...(compact && {border:0}) }}><Stack spacing={1.5}>
    <Stack direction="row" flexWrap="wrap" alignItems="center" justifyContent="space-between">
      <Typography variant="h6">{uiLabel("训练周期与统一验收")}</Typography>
      {compact && !readOnly && <Button variant="outlined" startIcon={<Add />} disabled={pending} onClick={() => setFormOpen(true)}>
        {cycleFormChanged || editingCycle ? '继续编辑周期' : '设置训练周期'}
      </Button>}
    </Stack>
    {compact && !readOnly && <Drawer anchor="right" open={formOpen} onClose={() => !pending && setFormOpen(false)}
      PaperProps={{role:'dialog','aria-label':'训练周期设置',sx:{width:'min(100vw, 480px)',p:2.5}}}>
      <Stack spacing={2.5}>
        <Stack direction="row" alignItems="center" justifyContent="space-between">
          <Typography variant="h6">{editingCycle ? '调整训练周期' : '设置训练周期'}</Typography>
          <Button disabled={pending} onClick={() => setFormOpen(false)}>收起</Button>
        </Stack>
        {error && <Alert severity="error">{error}</Alert>}
        {form}
      </Stack>
    </Drawer>}
    {error && <Alert severity="error" action={<Button disabled={pending || loading} onClick={() => setReload(value => value + 1)}>重新读取训练周期</Button>}>{error}</Alert>}{loading && <CircularProgress size={22} aria-label={uiLabel("正在读取训练周期")} />}
    {!loading && !error && !cycles.length && <Typography color="text.secondary">{uiLabel("尚未设置训练周期。")}</Typography>}
    {!loading && cycles.length < cycleTotal && <Button disabled={pending || loadingMoreCycles} onClick={loadMoreCycles}>{loadingMoreCycles ? '正在读取周期…' : `加载更多周期（已显示 ${cycles.length} / ${cycleTotal}）`}</Button>}
    {[...cycles].sort((a, b) => Number(a.status === 'accepted') - Number(b.status === 'accepted')).map(cycle => {
      const ended = cycle.end_date < today;
      const upcoming = cycle.start_date > today;
      const periodLabel = ended ? '周期已结束' : upcoming ? '尚未开始' : '进行中';
      const pendingReviews = cycle.pending_reviews_count;
      const mayAccept = !loading && !error && cycle.status === 'open' && ended && pendingReviews === 0;
      return <Box key={cycle.id} sx={{ p: 1.5, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover' }}><Stack spacing={1}>
        <Stack direction="row" spacing={1} alignItems="center"><Typography fontWeight="medium">{cycle.title}</Typography>
          <Chip size="small" label={cycle.status === 'accepted' ? '已验收' : uiLabel(periodLabel)} color={cycle.status === 'accepted' ? 'success' : 'default'} /></Stack>
        <Typography variant="body2">{uiLabel("周期：")}{cycle.start_date} 至 {cycle.end_date}</Typography>
        {!readOnly && cycle.status === 'open' && upcoming && cycle.feedback_count === 0 &&
          <Box><Button size="small" disabled={pending || cycleFormChanged} onClick={() => { cycleAttempt.current = null; setFormOpen(true); setEditingCycle(cycle); setTitle(cycle.title); setStart(cycle.start_date); setEnd(cycle.end_date); }}>{uiLabel("调整周期")}</Button></Box>}
        {typeof cycle.feedback_count === 'number' && <Typography variant="body2">{uiLabel("训练反馈")}{' '}{cycle.feedback_count} {uiLabel("条 · 已核验")}{' '}{cycle.verified_count ?? 0} {uiLabel("条 · 待核验")}{' '}{pendingReviews ?? '—'} 条</Typography>}
        {cycle.acceptance && <><Typography variant="body2">{uiLabel("验收时间：")}{dateText(cycle.acceptance.accepted_at)}</Typography>
          <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{uiLabel("验收记录：")}{cycle.acceptance.note}</Typography></>}
        {ended && <Box><RehabReportAction label="生成本期报告" context={{
          patientId, planId, role, startDate: cycle.start_date, endDate: cycle.end_date,
        }} /></Box>}
        {!readOnly && cycle.status === 'open' && <><TextField label={uiLabel("周期验收记录")} multiline minRows={2} value={note[cycleNoteKey(cycle)] || ''} disabled={pending || !ended}
          inputProps={{ maxLength: 2000 }} onChange={event => { cycleAttempt.current = null; setNote(value => ({ ...value, [cycleNoteKey(cycle)]: event.target.value })); }} />
          {!ended && <Typography variant="caption" color="text.secondary">{uiLabel("周期结束后可验收（北京时间）")}</Typography>}
          {pendingReviews !== undefined && pendingReviews > 0 && <Alert severity="info">{uiLabel("还有")}{' '}{pendingReviews} {uiLabel("条训练反馈待核验")}</Alert>}
          <Box><Button variant="contained" disabled={pending || !mayAccept || !(note[cycleNoteKey(cycle)] || '').trim()} onClick={() => accept(cycle)}>{uiLabel("完成本周期验收")}</Button></Box></>}
      </Stack></Box>;
    })}
    {!readOnly && !compact && <><Divider /><Typography variant="subtitle1">{editingCycle ? '调整训练周期' : '设置训练周期'}</Typography>
    {form}</>}
  </Stack></Paper>;
}

type ReviewState = 'editing' | 'saving' | 'idle';
const reviewKey = (row: ClinicalFeedback) => row.id + ':' + (row.clinical_review?.revision ?? 0);

function useReviewState(report: (state: ReviewState) => void, saving: boolean, editing: boolean) {
  React.useLayoutEffect(() => {
    report(saving ? 'saving' : editing ? 'editing' : 'idle');
    return () => report('idle');
  }, [report, saving, editing]);
}

function FeedbackList({ isDoctor, panels, planId, feedbackId, publication, refreshCycles, onReviewState }: {
  isDoctor: boolean; onReviewState: (state: ReviewState) => void;
  panels?: { cycles: React.ReactNode; reports: React.ReactNode };
  planId: string; feedbackId?: string; publication: DraftState['published']; refreshCycles: () => void }) {
  const { label: uiLabel } = useInterface();
  const [rows, setRows] = useState<ClinicalFeedback[]>([]);
  const [total, setTotal] = useState(0);
  const [overview, setOverview] = useState<FeedbackOverview | null>(null);
  const [page, setPage] = useState(0);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reviewReceipt, setReviewReceipt] = useState('');
  const [tab, setTab] = useState(0);
  const [selected, setSelected] = useState('');
  const [readyVideos, setReadyVideos] = useState<Record<string, boolean>>({});
  const [openMedia, setOpenMedia] = useState<Record<string, boolean>>({});
  const videosFor = (row: ClinicalFeedback) => [
    ...(row.attachments || []), ...(row.supplements || []).flatMap(entry => entry.attachments || []),
  ].filter(item => item.content_type.startsWith('video/'));
  const videoState = (row: ClinicalFeedback) => (id: string, ready: boolean) =>
    setReadyVideos(previous => ({ ...previous, [reviewKey(row) + ':' + id]: ready }));
  const canVerify = (row: ClinicalFeedback) => {
    const videos = videosFor(row);
    return videos.length > 0 && videos.every(item => readyVideos[reviewKey(row) + ':' + item.id]);
  };
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [reviewing, setReviewing] = useState(false);
  const hasNote = Object.values(reviewNotes).some(note => note.trim());
  useReviewState(onReviewState, reviewing, hasNote);
  useEffect(() => {
    const controller = new AbortController();
    setRows([]); setOverview(null); setReadyVideos({}); setOpenMedia({}); setTotal(0); setLoading(true); setError('');
    api.feedback(planId, page * LIMIT, LIMIT, controller.signal, feedbackId).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!Array.isArray(data.items) || !Number.isSafeInteger(data.total) || data.total < data.items.length ||
          data.items.some(item => item.plan_id !== planId || (feedbackId && item.id !== feedbackId))) throw new Error('invalid feedback response');
      const last = Math.max(0, Math.ceil(data.total / LIMIT) - 1);
      if (page > last) { setPage(last); return; }
      // A refreshed or superseded submission cannot inherit the old review note.
      setReviewNotes(notes => {
        const next = { ...notes };
        for (const row of data.items) {
          for (const key of Object.keys(next)) {
            if (key.startsWith(row.id + ':') && (row.clinical_review?.status !== 'pending' || key !== reviewKey(row))) delete next[key];
          }
        }
        return next;
      });
      setRows(data.items); setTotal(data.total);
      setOverview((data as typeof data & { overview?: FeedbackOverview | null }).overview ?? null);
    }).catch(failure => { if (!controller.signal.aborted) setError(workbenchError(failure, '患者反馈加载失败，请重试。')); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [planId, page, reload, feedbackId]);
  const labels = { completed: '已执行', partial: '部分执行', not_done: '未执行' };
  const closeRecord = () => { setSelected(''); setReadyVideos({}); };
  const refreshFeedback = () => {
    closeRecord();
    setReload(value => value + 1);
    refreshCycles();
  };
  const review = async (row: ClinicalFeedback, status: 'verified' | 'return_for_supplement') => {
    if (status === 'verified' && !canVerify(row)) return;
    const note = (reviewNotes[reviewKey(row)] || '').trim();
    if (row.training_slot && !note) { setError('请填写本次训练的指导意见。'); return; }
    if (status === 'return_for_supplement' && !note) { setError('退回补充时请填写原因。'); return; }
    setReviewing(true); setError(''); setReviewReceipt('');
    try {
      const revision = row.clinical_review?.revision ?? 0;
      const { data } = await api.reviewFeedback(planId, row.id, { expected_revision: revision, status, note });
      if (!matchesTrainingReview(data?.feedback, planId, row.id, revision, status)) {
        setRows([]);
        setError('未能核实训练核验回执，请刷新反馈查看最新结果。');
        return;
      }
      setReviewNotes(value => ({ ...value, [reviewKey(row)]: '' }));
      setReviewReceipt(status === 'verified' ? '训练记录核验通过。' : '已退回，等待患者补充训练记录。');
      refreshFeedback();
    } catch (failure) { setError(workbenchError(failure, '视频核验未保存，请刷新反馈后重试。')); }
    finally { setReviewing(false); }
  };
  const recordName = (row: ClinicalFeedback) => publication?.version_id === row.version_id
    ? publication.items.find(item => item.item_id === row.prescription_item_id)?.name || '当前方案干预反馈'
    : '历史方案干预反馈';
  const details = (row: ClinicalFeedback) => <Box sx={{ p: 2, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover' }} key={row.id}>
      <Typography fontWeight="medium">{recordName(row)}</Typography>
      {!row.medication_log && <Typography>{labels[row.execution_status] || '执行情况未识别'} · {dateText(row.performed_at)}</Typography>}
      <DietDiaryDetails meal={row.diet_log} />
      <MedicationDoseDetails dose={row.medication_log} />
      {row.feelings && <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{row.feelings}</Typography>}
      {(row.attachments?.length || row.supplements?.some(s => s.attachments?.length)) && <Button
        onClick={() => {
          const key = reviewKey(row);
          if (openMedia[key]) setReadyVideos(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => !id.startsWith(key + ':'))));
          setOpenMedia(previous => ({ ...previous, [key]: !previous[key] }));
        }}>{openMedia[reviewKey(row)] ? '收起附件' : '加载附件'}</Button>}
      {openMedia[reviewKey(row)] && <FeedbackAttachments planId={planId} onVideo={videoState(row)} items={row.attachments} />}
      {row.supplements?.map(supplement => <Box key={supplement.id}><Typography variant="body2">{uiLabel("患者补充：")}{supplement.note}</Typography>
        {openMedia[reviewKey(row)] && <FeedbackAttachments planId={planId} onVideo={videoState(row)} items={supplement.attachments} />}</Box>)}
      {openMedia[reviewKey(row)] && row.intervention_type === 'exercise' && row.execution_status !== 'not_done' && videosFor(row).length > 0 && (
        <PoseAnalysisCard planId={planId} feedbackId={row.id} allowReanalyze />
      )}
      {row.intervention_type === 'exercise' && row.execution_status !== 'not_done' && <Stack spacing={1} sx={{ mt: 1 }}>
        <Typography variant="subtitle2">{uiLabel("训练视频人工核验：")}{row.clinical_review?.status === 'verified' ? '已通过' : row.clinical_review?.status === 'return_for_supplement' ? '已退回补充' : uiLabel("待核验")}</Typography>
        {row.clinical_review?.reviewed_at && <Typography variant="body2">{uiLabel("最近核验：")}{dateText(row.clinical_review.reviewed_at)}</Typography>}
        {row.clinical_review?.note && <Typography variant="body2">{uiLabel("核验意见：")}{row.clinical_review.note}</Typography>}
        {row.clinical_review?.status === 'pending' && row.training_slot && isDoctor &&
          <Typography variant="body2">本场训练由负责的治疗师提交指导意见。</Typography>}
        {row.clinical_review?.status === 'pending' && !(isDoctor && row.training_slot) && <>
          <Typography role="status" variant="body2" color="text.secondary">
            {uiLabel(!videosFor(row).length ? '未附训练视频，请退回补充。' : canVerify(row)
              ? '视频可播放，请观看后进行人工核验。' : '请加载并播放每段训练视频；无法核实时可退回补充。')}
          </Typography>
          <TextField label={uiLabel("本次核验意见")} required={!!row.training_slot} helperText={row.training_slot ? row.training_slot.replace('T', ' ') + ' · 请填写指导意见' : uiLabel("通过时选填，退回时必填")} multiline minRows={2} value={reviewNotes[reviewKey(row)] || ''} disabled={reviewing}
          inputProps={{ maxLength: 2000 }} onChange={event => setReviewNotes(value => ({ ...value, [reviewKey(row)]: event.target.value }))} />
          <Stack direction="row" spacing={1}><Button disabled={reviewing || !canVerify(row) || (!!row.training_slot && !reviewNotes[reviewKey(row)]?.trim())} onClick={() => review(row, 'verified')}>{uiLabel("核验通过")}</Button>
            <Button color="warning" disabled={reviewing || !(reviewNotes[reviewKey(row)] || '').trim()} onClick={() => review(row, 'return_for_supplement')}>{uiLabel("退回补充")}</Button></Stack></>}
      </Stack>}
    </Box>;
  return <Stack spacing={1.5}>
    {panels && <>
      {!loading && !error && <ProgressOverview rows={rows} total={total} page={page} overview={overview} />}
      <Tabs value={tab} onChange={(_, value) => setTab(value)} aria-label="进度明细" variant="fullWidth"
        sx={{borderBottom:1,borderColor:'divider','& .MuiTab-root':{minWidth:0,px:0.25}}}>
        {['执行反馈','周期验收','康复报告'].map((title,i) => <Tab key={title} label={title} id={'progress-tab-'+i} aria-controls={'progress-panel-'+i} />)}
      </Tabs>
      <div hidden={tab !== 1} role="tabpanel" id="progress-panel-1" aria-labelledby="progress-tab-1">{panels.cycles}</div>
      <div hidden={tab !== 2} role="tabpanel" id="progress-panel-2" aria-labelledby="progress-tab-2">{panels.reports}</div>
    </>}
    <div hidden={!!panels && tab !== 0} role={panels ? 'tabpanel' : undefined} id="progress-panel-0" aria-labelledby={panels ? 'progress-tab-0' : undefined}>
    <Stack spacing={1.5}>
    <Stack direction="row" justifyContent="space-between"><Typography variant="h6">{uiLabel("患者执行反馈")}</Typography>
      <Button onClick={refreshFeedback} disabled={loading || reviewing}>{uiLabel("刷新反馈")}</Button></Stack>
    {loading && <CircularProgress size={24} aria-label={uiLabel("正在加载患者反馈")} />}{error && <Alert severity="error">{error}</Alert>}
    {reviewReceipt && <Alert severity="success" role="status">{reviewReceipt}</Alert>}
    {!panels && !loading && !error && rows.length === 0 && <Typography>{uiLabel("暂无患者反馈。")}</Typography>}
    {rows.map(row => {
      const name = recordName(row);
      if (!panels) return details(row);
      const status = trainingReview(row)?.status;
      return <Box key={row.id}>
        <Button fullWidth onClick={() => setSelected(row.id)} aria-haspopup="dialog"
          sx={{justifyContent:'space-between',flexWrap:'wrap',textAlign:'left',gap:1,p:1.5,border:1,borderColor:'divider'}}>
          <Box component="span" sx={{overflowWrap:'anywhere'}}>{name}
            <Typography component="span" display="block" variant="body2" color="text.secondary">
              {dateText(row.performed_at)} · {labels[row.execution_status]}
            </Typography>
          </Box>
          <Chip component="span" size="small" color={status === 'verified' ? 'success' : status ? 'warning' : 'default'}
            label={reviewNotes[reviewKey(row)]?.trim() ? '继续核验' : status === 'pending' ? '待核验' : status === 'verified' ? '已通过' : status === 'return_for_supplement' ? '待补交' : '查看记录'} />
        </Button>
        {selected === row.id && <Drawer open anchor="right" onClose={() => !reviewing && closeRecord()}
          PaperProps={{role:'dialog','aria-label':'执行记录详情',sx:{width:'min(100vw, 580px)',p:2}}}>
          <Stack spacing={2}>
            <Stack direction="row" alignItems="center" justifyContent="space-between">
              <Typography variant="h6">执行记录详情</Typography>
              <Button disabled={reviewing} onClick={closeRecord}>收起</Button>
            </Stack>
            {error && <Alert severity="error">{error}</Alert>}
            {details(row)}
          </Stack>
        </Drawer>}
      </Box>;
    })}
    {total > LIMIT && <TablePagination component="div" count={total} page={page} rowsPerPage={LIMIT} rowsPerPageOptions={[]}
      onPageChange={(_, next) => setPage(next)} labelDisplayedRows={({ from, to, count }) => `${from}-${to} 共 ${count}`} />}
    </Stack></div>
  </Stack>;
}

function GenerationContext({ planId, patientId, draftGoal, disabled, onUse }: {
  planId: string; patientId: string; draftGoal: string; disabled: boolean; onUse: (target: string) => void;
}) {
  const { text } = useInterface();
  const { data, loading, reload } = useAsyncResource(
    useCallback((signal: AbortSignal) => readEpisode(planId, patientId, 0, signal), [planId, patientId]),
  );
  if (loading) return <Typography role="status" variant="body2">{text('正在读取疗程…', 'Loading course…')}</Typography>;
  if (!data) return <Alert severity="warning" action={<Button onClick={reload}>{text('重试读取疗程', 'Retry course')}</Button>}>
    {text('未能核对本方案的疗程资料。', 'Could not verify the course for this plan.')}
  </Alert>;
  const goal = data.assignment?.goal;
  const target = goal?.target?.trim();
  return <Stack spacing={0.75} sx={{ overflowWrap: 'anywhere' }}>
    {target && <Stack spacing={0.5}>
      <Typography variant="subtitle2">{text('疗程目标', 'Course goal')} · {target}</Typography>
      <Typography variant="body2" color="text.secondary">{[goal?.measure, goal?.due].filter(Boolean).join(' · ')}</Typography>
      {!data.closed && !draftGoal.trim() && <Box><Button disabled={disabled} onClick={() => onUse(target)}>
        {text('填入草稿康复目标', 'Use as draft goal')}
      </Button></Box>}
      {draftGoal.trim() && <Typography role="status" variant="body2">
        {draftGoal.trim() === target ? text('草稿目标与疗程一致', 'Draft goal matches course') :
          text('草稿目标不同，已保留原文，请在编辑时核对。', 'Different draft goal retained. Check it in the editor.')}
      </Typography>}
    </Stack>}
    {data.facts && <Box component="details">
      <Typography component="summary" variant="subtitle2" sx={{ cursor: 'pointer', color: 'primary.main', display: 'list-item' }}>
        {text('核对训练反馈与评估', 'Check feedback and assessments')}
      </Typography>
      <EpisodeFacts data={data} />
    </Box>}
  </Stack>;
}

function PlanEditor({ actor, plan, patientName, onClose, onChanged, progress = false, isDoctor }: {
  actor: Actor; plan: ClinicalPlan; patientName:string; onClose: () => void; onChanged: () => void; progress?: boolean; isDoctor: boolean;
}) {
  const { ask, prompt } = useDecision(plan._id);
  const { label: uiLabel, text } = useInterface();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const feedbackId = params.get('feedbackId') || undefined;
  const showAllFeedback = () => {
    const next = new URLSearchParams(params); next.delete('feedbackId');
    setParams(next, {replace:true, state:location.state});
  };
  const navigate = useNavigate();
  const stage = progress ? 'progress' : planStage(params.get('stage'));
  const stageLabel: Record<PlanStage, string> = {
    basis: uiLabel('核对依据'), edit: uiLabel('编辑草稿'), publish: uiLabel('确认发布'),
    progress: uiLabel('训练反馈'), followup: text('患者随访', 'Follow-up'),
    completion: text('复评结案', 'Reassessment'),
  };
  const setStage = (value: PlanStage) => {
    if (progress) {
      const to = planReturn(patientId, { patientId, planId, stage: value, page: journeyState.planContext?.page });
      if (to) navigate(to, { state: journeyState });
      return;
    }
    const next = new URLSearchParams(params);
    next.set('stage', value);
    setParams(next, { replace: true, state: location.state });
  };
  const patientId = plan.patient_id;
  const planId = plan._id;
  const journeyState = usePlanJourney(actor, patientId, planId, progress);
  const destinations = careDestinations(actor.role, patientId, journeyState.planContext);
  const [snapshot, setSnapshot] = useState<DraftState | null>(null);
  const [form, setForm] = useState(emptyContent);
  const [items, setItems] = useState<DraftItem[]>([]);
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));
  const [selectedItem, setSelectedItem] = useState(0);
  const [mobileEditorOpen, setMobileEditorOpen] = useState(false);
  const [library, setLibrary] = useState<{ id: string; name: string; video_url: string }[]>([]);
  const [questionnaireTasks, setQuestionnaireTasks] = useState<PatientSelfTask[]>([]);
  const [questionnaireTasksLoading, setQuestionnaireTasksLoading] = useState(false);
  const [questionnaireDialogOpen, setQuestionnaireDialogOpen] = useState(false);
  const [questionnaireTasksError, setQuestionnaireTasksError] = useState('');
  const [questionnaireTasksRevision, setQuestionnaireTasksRevision] = useState(0);
  const [questionnaireTargetIndex, setQuestionnaireTargetIndex] = useState<number | null>(null);
  const hasQuestionnaireItems = items.some(item => item.intervention_type === 'questionnaire');
  useEffect(() => {
    if (progress) return;
    const controller = new AbortController();
    httpClient.post('/rehabilitation/exercises/list', { skip: 0, limit: 100 }, { signal: controller.signal }).then(({ data }) => {
      if (!Array.isArray(data)) return;
      setLibrary(data.flatMap(row => {
        if (!row || typeof row !== 'object') return [];
        const entry = row as Record<string, unknown>;
        const videoUrl = typeof entry.video_url === 'string' ? entry.video_url : '';
        const name = typeof entry.name === 'string' ? entry.name : '';
        const id = typeof entry._id === 'string' ? entry._id : typeof entry.id === 'string' ? entry.id : videoUrl;
        return safeGuidanceVideo(videoUrl) && name ? [{ id, name, video_url: videoUrl }] : [];
      }));
    }).catch(() => { if (!controller.signal.aborted) setLibrary([]); });
    return () => controller.abort();
  }, [progress]);
  useEffect(() => {
    if (progress || !hasQuestionnaireItems) { setQuestionnaireTasksLoading(false); return; }
    const controller = new AbortController();
    setQuestionnaireTasksLoading(true); setQuestionnaireTasksError(''); setQuestionnaireTasks([]);
    void (async () => {
      try {
        const all: PatientSelfTask[] = [];
        let skip = 0;
        let total = 0;
        do {
          const page = await formIntegrationService.listPatientSelfTasks(skip, 100, controller.signal, plan.patient_id, plan._id);
          if (!Array.isArray(page.items) || !Number.isSafeInteger(page.total) || page.total < 0) throw new Error('问卷任务列表格式无效');
          all.push(...page.items.filter(task => validQuestionnaireTaskId(task.id) && task.patientId === plan.patient_id));
          total = page.total;
          skip += page.limit || 100;
        } while (skip < total && skip <= 10_000 && !controller.signal.aborted);
        if (!controller.signal.aborted) setQuestionnaireTasks(all);
      } catch {
        if (!controller.signal.aborted) setQuestionnaireTasksError('患者自填问卷任务读取失败；仍可保留历史处方项或重试加载方案。');
      } finally { if (!controller.signal.aborted) setQuestionnaireTasksLoading(false); }
    })();
    return () => controller.abort();
  }, [plan.patient_id, plan._id, progress, hasQuestionnaireItems, questionnaireTasksRevision]);
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [feedbackState, setFeedbackState] = useState<ReviewState>('idle');
  const [cycleState, setCycleState] = useState<ReviewState>('idle');
  const reviewState = cycleState === 'saving' || feedbackState === 'saving' ? 'saving'
    : cycleState === 'editing' || feedbackState === 'editing' ? 'editing' : 'idle';
  const [writingPlan, setPending] = useState(false);
  const pending = writingPlan || reviewState === 'saving';
  const [completionDraft, setCompletionDraft] = useState({ publication: '', note: '' });
  const completionNote = completionDraft.publication === snapshot?.published_version_id ? completionDraft.note : '';
  const unsaved = dirty || Boolean(completionNote) || reviewState === 'editing';
  const blockExit: BlockerFunction = useCallback(({ currentLocation, nextLocation }) => {
    if (!unsaved && !pending) return false;
    const current = new URLSearchParams(currentLocation.search);
    const next = new URLSearchParams(nextLocation.search);
    return currentLocation.pathname !== nextLocation.pathname
      || current.get('patientId') !== next.get('patientId')
      || current.get('planId') !== next.get('planId')
      || (reviewState !== 'idle' && current.get('stage') !== next.get('stage'));
  }, [unsaved, pending, reviewState]);
  const blocker = useBlocker(blockExit);
  const [pendingLocalExit, setPendingLocalExit] = useState<(() => void) | null>(null);
  const confirmLocalExit = useCallback((action: () => void) => setPendingLocalExit(() => action), []);
  useDraftExitGuard(unsaved || pending, confirmLocalExit);
  useEffect(() => {
    if (!unsaved && !pending) return;
    const confirmUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', confirmUnload);
    return () => window.removeEventListener('beforeunload', confirmUnload);
  }, [unsaved, pending]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [reload, setReload] = useState(0);
  const [needsReload, setNeedsReload] = useState(false);
  const [replaceTraining, setReplaceTraining] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [medicationReconciled, setMedicationReconciled] = useState(false);
  const [declaration, setDeclaration] = useState<SignatureDeclaration | null>(null);
  const [declarationAcknowledged, setDeclarationAcknowledged] = useState(false);
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [withdrawAction, setWithdrawAction] = useState<'withdraw' | 'cancel' | 'archive'>('withdraw');
  // T77 方案版本历史（管理页内直达入口）
  const [generationOpen, setGenerationOpen] = useState(false);
  const [generationMode, setGenerationMode] = useState<'exercise' | 'comprehensive'>(isDoctor ? 'comprehensive' : 'exercise');
  const [generationBasis, setGenerationBasis] = useState<GenerationBasisPreview | null>(null);
  const [basisError, setBasisError] = useState('');
  const [reviewedSummary, setReviewedSummary] = useState('');
  const [replaceGenerated, setReplaceGenerated] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [cycleRefresh, setCycleRefresh] = useState(0);
  const alive = useRef(true);
  const attempt = useRef<{ signature: string; id: string } | null>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const requestId = (action: string, body: unknown) => {
    const signature = JSON.stringify([action, body]);
    if (!attempt.current || attempt.current.signature !== signature) attempt.current = { signature, id: operationId() };
    return attempt.current.id;
  };
  useEffect(() => {
    if (progress) return;
    const controller = new AbortController();
    api.signatureDeclaration(controller.signal).then(({ data }) => {
      if (!controller.signal.aborted && data && typeof data.declaration === 'string' && data.declaration.trim()) {
        setDeclaration(data);
      }
    }).catch(() => { if (!controller.signal.aborted) setDeclaration(null); });
    return () => controller.abort();
  }, [progress]);
  const apply = (data: DraftState) => {
    if (data.plan_id !== plan._id || !Number.isSafeInteger(data.publication_revision) ||
        (data.draft && (!Array.isArray(data.draft.items) || !Number.isSafeInteger(data.draft.revision)))) {
      throw new Error('方案读取结果不匹配，请重新加载。');
    }
    setSnapshot(data); setReplaceTraining(false); setNeedsReload(false); setDirty(false); setConfirmed(false); setSelectedItem(0);
    setMedicationReconciled(false);
    setDeclarationAcknowledged(false); setNote('');
    if (data.draft) { setForm(contentForm(data.draft.content)); setItems(data.draft.items); setEditing(true); }
    else if (!data.has_publication_history) { setForm(contentForm(plan)); setItems([]); setEditing(true); }
    else { setForm(emptyContent()); setItems([]); setEditing(false); }
  };
  useEffect(() => {
    const controller = new AbortController();
    setSnapshot(null); setLoading(true); setError('');
    api.draft(plan._id, controller.signal).then(({ data }) => { if (!controller.signal.aborted) apply(data); })
      .catch(failure => { if (!controller.signal.aborted) setError(workbenchError(failure, '方案读取失败，请重试。')); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  // This editor is keyed by plan and actor; plan identity cannot change in place.

  }, [plan._id, reload]);
  useEffect(() => {
    if (!generationOpen) return;
    const controller = new AbortController();
    setGenerationBasis(null);
    setBasisError('');
    setReviewedSummary('');
    api.generationBasis(plan._id, controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) setGenerationBasis(data);
    }).catch(failure => {
      if (!controller.signal.aborted) setBasisError(workbenchError(failure, '未找到可用的已审阅随访。'));
    });
    return () => controller.abort();
  }, [generationOpen, plan._id, reload]);
  const changed = () => { setDirty(true); setReplaceTraining(false); setConfirmed(false); setMedicationReconciled(false); setMessage(''); setError(''); };
  const [recommendOpen, setRecommendOpen] = useState(false);
  const addRecommendedExercises = (selected: Exercise[]) => {
    if (!selected.length) return;
    const additions: DraftItem[] = selected.map(exercise => {
      const exerciseId = exercise.id || exercise._id || '';
      return {
        intervention_type: 'exercise',
        exercise_id: exerciseId || undefined,
        name: exercise.name || '推荐训练动作',
        instructions: exercise.description || undefined,
      };
    });
    setItems(value => {
      const room = Math.max(0, 200 - value.length);
      const next = [...value, ...additions.slice(0, room)];
      setSelectedItem(Math.max(0, next.length - 1));
      return next;
    });
    changed();
    setRecommendOpen(false);
    setMessage(uiLabel(`已将 ${selected.length} 个推荐动作加入草稿，请核对强度与频次后保存。`));
  };
  const addItem = (type: DraftItem['intervention_type']) => {
    setSelectedItem(items.length);
    setItems(value => [...value, type === 'questionnaire'
      ? { intervention_type: type, name: '患者自填问卷', questionnaire_phase: null }
      : { intervention_type: type, name: '' }]);
    changed();
    if (isMobile) setMobileEditorOpen(true);
  };
  const moveItem = (index: number, offset: -1 | 1) => {
    const destination = index + offset;
    if (destination < 0 || destination >= items.length) return;
    setItems(value => {
      const reordered = [...value];
      [reordered[index], reordered[destination]] = [reordered[destination], reordered[index]];
      return reordered;
    });
    setSelectedItem(destination);
    changed();
  };
  const duplicateItem = (index: number) => {
    const source = items[index];
    if (!source || items.length >= 200) return;
    const copy: DraftItem = {
      ...source,
      item_id: undefined,
      name: source.name ? `${source.name}（副本）` : '',
      schedule: source.schedule ? { ...source.schedule } : source.schedule,
      execution_requirements: source.execution_requirements ? [...source.execution_requirements] : source.execution_requirements,
      applicability_conditions: source.applicability_conditions ? [...source.applicability_conditions] : source.applicability_conditions,
      diet_fields: source.diet_fields ? { ...source.diet_fields } : source.diet_fields,
      medication_fields: source.medication_fields ? {
        ...source.medication_fields,
        daily_dose_times: Array.isArray(source.medication_fields.daily_dose_times)
          ? [...source.medication_fields.daily_dose_times]
          : source.medication_fields.daily_dose_times,
      } : source.medication_fields,
    };
    setItems(value => [...value.slice(0, index + 1), copy, ...value.slice(index + 1)]);
    setSelectedItem(index + 1);
    changed();
  };
  const applyPresetTemplate = async (key: string) => {
    const preset = REHAB_PRESET_TEMPLATES.find(entry => entry.key === key);
    if (!preset) return;
    if ((items.length > 0 || form.name.trim() || form.goal.trim() || form.description.trim() || form.frequency.trim() || form.patient_instructions.trim()) && !await ask('replace', uiLabel('导入标准模板将覆盖当前草稿基本信息与干预列表，是否继续？'))) {
      return;
    }
    setForm(current => ({ ...current, ...preset.content }));
    setItems(preset.items.map(item => ({
      ...item,
      schedule: item.schedule ? { ...item.schedule } : undefined,
      execution_requirements: item.execution_requirements ? [...item.execution_requirements] : undefined,
    })));
    setSelectedItem(0);
    changed();
  };
  const mutation = async (action: () => Promise<void>) => {
    setPending(true); setError(''); setMessage('');
    try { await action(); }
    catch (failure) {
      if (!alive.current) return;
      if ((failure as { response?: { status?: number } })?.response?.status === 409) setNeedsReload(true);
      setError(workbenchError(failure, failure instanceof Error && !(failure as { response?: unknown }).response ? failure.message : '操作结果未确认，请保留当前内容并重试同一操作，或重新加载核查。'));
    } finally { if (alive.current) setPending(false); }
  };
  const save = () => mutation(async () => {
    if (!snapshot) return;
    const invalidItem = items.findIndex(item => !item.name.trim() ||
      (item.intervention_type === 'questionnaire' && !validQuestionnaireTaskId(item.questionnaire_task_id || '')));
    if (invalidItem >= 0) setSelectedItem(invalidItem);
    const body = { expected_draft_id: snapshot.draft?.id || null, expected_draft_revision: snapshot.draft?.revision ?? null,
      content: contentPayload(form), items: validateItems(items) };
    const response = await api.save(plan._id, { ...body, request_id: requestId('save', body) });
    if (!alive.current) return;
    apply(response.data); setStage('publish'); attempt.current = null; setMessage('草稿已保存，患者尚看不到这次修改。'); onChanged();
  });
  const generationIssue = generationOpen ? draftContentIssue(form) : "";
  const generate = () => mutation(async () => {
    if (!snapshot || !generationBasis || (items.length > 0 && !replaceGenerated)) return;
    const body = { expected_draft_id: snapshot.draft?.id || null,
      expected_draft_revision: snapshot.draft?.revision ?? null,
      content: contentPayload(form), basis: generationBasis.basis, replace_generated: replaceGenerated };
    let response;
    if (generationMode === 'comprehensive') {
      if (!generationBasis.matching_definition?.questions.length) return;
      response = await api.generateComprehensive(plan._id, { ...body, request_id: requestId('comprehensive', body) });
    } else {
      const exercise = { ...body, reviewed_summary: reviewedSummary.trim() };
      if (!exercise.reviewed_summary) return;
      response = await api.generate(plan._id, { ...exercise, request_id: requestId('generate', exercise) });
    }
    if (!alive.current) return;
    apply(response.data);
    attempt.current = null;
    setGenerationOpen(false); setStage('edit');
    setReviewedSummary('');
    setReplaceGenerated(false);
    setMessage(uiLabel(generationMode === 'comprehensive'
      ? '已按签认规则生成待审核条目。请核对、补充缺项并确认用药与运动安排。'
      : '已生成待审核运动候选，请核实每项内容并填写剂量。'));
    onChanged();
  });
  const previousTraining = snapshot?.published?.items.filter(item => item.training_slots?.length) ?? [];
  const replacing = previousTraining.length > 0;
  const scheduled = items.some(item => item.training_slots);
  const incompleteSchedule = scheduled && (!form.end_date || items.some(item => item.intervention_type === 'exercise'
    && (!item.training_slots?.length || !(item.description?.trim() || item.patient_instructions?.trim() || item.execution_requirements?.length))));
  const requiresDoctorForDoseTimes = items.some(item => doseTimes(item.medication_fields?.daily_dose_times).length > 0);
  const needsMedicationReview = requiresDoctorForDoseTimes || (!!snapshot?.draft?.comprehensive_generation &&
    items.some(item => item.intervention_type === 'medication'));
  const publish = () => mutation(async () => {
    if (!snapshot?.draft || dirty || !confirmed || !declarationAcknowledged || !note.trim()) {
      throw new Error('请先保存草稿，核对完整内容，阅读签署声明并勾选确认，填写确认说明。');
    }
    const body = { draft_id: snapshot.draft.id, expected_draft_revision: snapshot.draft.revision,
      expected_publication_id: snapshot.published_version_id, confirmed: true as const,
      ...(replacing && replaceTraining ? { training_replacement_confirmed: true as const } : {}),
      ...(needsMedicationReview && medicationReconciled ? { medication_reconciled: true as const } : {}),
      declaration_acknowledged: true as const, confirmation_note: note.trim() };
    await api.publish(plan._id, { ...body, request_id: requestId('publish', body) });
    if (!alive.current) return;
    attempt.current = null; setMessage('发布操作已处理，正在刷新方案状态。'); setReload(value => value + 1); onChanged();
  });
  const withdraw = () => mutation(async () => {
    if (!snapshot?.published_version_id || !reason.trim()) throw new Error('请填写本次操作的原因。');
    const body = { expected_publication_id: snapshot.published_version_id, reason: reason.trim(), action: withdrawAction };
    await api.withdraw(plan._id, { ...body, request_id: requestId('withdraw', body) });
    if (!alive.current) return;
    attempt.current = null; setReason(''); setMessage('操作已处理，正在刷新方案状态。历史记录仍保留。'); setReload(value => value + 1); onChanged();
  });
  const keepEditing = () => {
    setPendingLocalExit(null);
    if (blocker.state === 'blocked') blocker.reset();
  };
  const discardChanges = () => {
    setPendingLocalExit(null);
    if (blocker.state === 'blocked') blocker.proceed();
    else pendingLocalExit?.();
  };
  const planActions = <Box sx={{display:"flex",flexWrap:"wrap",gap:1}}><Button variant="text" disabled={pending || loading} onClick={() => {
        const reloadDraft = () => { setCompletionDraft({ publication: '', note: '' }); setReload(value => value + 1); };
        if (unsaved) confirmLocalExit(reloadDraft);
        else reloadDraft();
      }}>{uiLabel("重新加载方案")}</Button>
        {!progress && <Button disabled={pending || loading} onClick={() => setHistoryOpen(true)}>{uiLabel("版本历史")}</Button>}</Box>;
  const cycles = !feedbackId && <TrainingCycles compact={progress} key={plan._id}
    planId={plan._id} patientId={plan.patient_id} role={isDoctor ? 'doctor' : 'health_manager'}
    onReviewState={setCycleState} refreshToken={cycleRefresh} readOnly={Boolean(snapshot?.published?.completion)} />;
  return <Paper component="section" variant="outlined" sx={{ p: {xs: 1.5, md: 3} }}>
    {prompt}
    <Stack spacing={2}>
      <Box sx={{ position: 'sticky', top: 0, zIndex: 2, bgcolor: 'background.paper', py: 1, borderBottom: 1, borderColor: 'divider' }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}>
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{patientName}</Typography>
        <Button data-navigation="" variant="text" sx={{flexShrink:0}} disabled={pending} onClick={onClose}>{uiLabel('返回方案列表')}</Button>
      </Stack>
      <Typography variant="h5" component="h2" sx={{ overflowWrap: 'anywhere', textWrap: 'balance' }}>{plan.name}</Typography>
      {!progress && !snapshot?.published?.completion && <>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5, display: 'none', '@container workspace (max-width: 29rem)': { display: 'block' } }}>
        {text('当前环节', 'Current step')} · <Box component="span" sx={{ color: 'text.primary', fontWeight: 700 }}>{stageLabel[stage]}</Box>
      </Typography>
      <Tabs value={stage} onChange={(_, next) => setStage(next)} aria-label={uiLabel('方案办理步骤')}
        variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile ScrollButtonComponent={StageScrollButton}
        sx={{
          mt: 1, borderBottom: 1, borderColor: 'divider',
          '& .MuiTabs-flexContainer': { display: 'grid', gridTemplateColumns: { xs: 'repeat(3,minmax(0,1fr))', md: 'repeat(6,minmax(0,1fr))' } },
          '& .MuiTabs-indicator': { display: 'none' },
          '& .MuiTab-root': { minWidth: 0, minHeight: 52, px: 0.5, py: 1, borderBottom: '3px solid transparent' },
          '& .Mui-selected': { borderColor: 'primary.main', bgcolor: 'action.selected', fontWeight: 700 },
          '& .Mui-focusVisible': { outline: '2px solid currentColor', outlineOffset: -3 },
          '@container workspace (max-width: 29rem)': {
            '& .MuiTabs-flexContainer': { display: 'flex' },
            '& .MuiTabs-scroller': { scrollSnapType: 'x mandatory' },
            '& .MuiTab-root': { flex: '0 0 100%', maxWidth: 'none', minWidth: 0, px: 1, whiteSpace: 'normal', overflowWrap: 'anywhere', scrollSnapAlign: 'start' },
            '& .MuiTab-iconWrapper': { display: 'none' },
            '& .MuiTabScrollButton-root': { minWidth: 44, minHeight: 44, borderRadius: 'var(--radius-control)', color: 'text.primary' },
            '& .MuiTabScrollButton-root.Mui-disabled': { opacity: 0.3 },
            '& .MuiTabScrollButton-root.Mui-focusVisible': { outline: '2px solid currentColor', outlineOffset: -3 },
          },
        }}>
        <Tab icon={<FactCheck fontSize="small" />} iconPosition="start" disabled={pending} value="basis" label={uiLabel('核对依据')} />
        <Tab icon={<EditNote fontSize="small" />} iconPosition="start" disabled={pending} value="edit" label={uiLabel('编辑草稿')} />
        <Tab icon={<Publish fontSize="small" />} iconPosition="start" disabled={pending} value="publish" label={uiLabel('确认发布')} />
        <Tab icon={<FitnessCenter fontSize="small" />} iconPosition="start" disabled={pending} value="progress" label={uiLabel('训练反馈')} />
        <Tab icon={<Forum fontSize="small" />} iconPosition="start" disabled={pending} value="followup" label={text('患者随访','Follow-up')} />
        <Tab icon={<TaskAlt fontSize="small" />} iconPosition="start" disabled={pending} value="completion" label={text('复评结案','Reassessment')} />
      </Tabs></>}
      {snapshot && !progress && <Stack direction="row" gap={1} flexWrap="wrap" sx={{mt:1.5}}><Chip label={snapshot.published_version_id ? '已发布 · 患者可见' : '未发布 · 患者不可见'} color={snapshot.published_version_id ? 'success' : 'default'} />
          {snapshot.draft && <Chip label={`草稿第 ${snapshot.draft.version_no} 版`} />}{completionNote && <Chip label={text("结案未提交","Unsaved conclusion")} color="warning" />}{dirty && <Chip label={uiLabel("有未保存修改")} color="warning" />}</Stack>}
      <Stack direction={{xs:'column',sm:'row'}} alignItems={{xs:'flex-start',sm:'center'}} gap={0.5} sx={{ mt: 1 }}>
        <Episode planId={plan._id} patientId={plan.patient_id} doctor={isDoctor} disabled={pending || unsaved || loading}
          identity={patientName + ' · ' + plan.name}
          stage={snapshot && !snapshot.published?.completion ? stage : undefined}
          onStage={snapshot && !snapshot.published?.completion ? setStage : undefined}
          onSaved={() => setReload(value => value + 1)} />
        {snapshot?.tracking && <Typography variant="body2" sx={{overflowWrap:'anywhere'}}>
          {snapshot.tracking.goal} · {snapshot.tracking.due} 复核
          {!!snapshot.tracking.pending && ` · 上次跟踪有${snapshot.tracking.pending}项待核对`}
        </Typography>}
      </Stack>
      </Box>
      {loading && <CircularProgress size={24} aria-label={uiLabel("正在读取方案")} />}{error && <Alert severity="error">{error}</Alert>}
      {message && <Alert severity="success">{message}</Alert>}
      {snapshot?.published?.completion && <Alert severity="success">
        {uiLabel('本阶段康复已完成')} · {dateText(snapshot.published.completion.completed_at)}
        <Typography sx={{ whiteSpace: 'pre-wrap' }}>{snapshot.published.completion.note}</Typography>
        <Typography variant="body2">{text('本方案已完成。请在“疗程目标与随访准备”中查看同疗程其他方案及结局签认状态。','Check the episode for other plans and the final outcome.')}</Typography>
        {snapshot.completion_signed_by && <Typography variant="caption" display="block">
          {uiLabel('签认医生编号')} {snapshot.completion_signed_by}
        </Typography>}
        {snapshot.completion_reassessment_id && <Button component={Link} size="small"
          state={journeyState} to={`/app/follow-ups/${encodeURIComponent(snapshot.completion_reassessment_id)}`}>{uiLabel('查看末次复评记录')}</Button>}
      </Alert>}
      {planActions}
      {snapshot && <>
        {!progress && !snapshot.published?.completion && <>
        {stage === 'basis' && <Stack spacing={1.5}>
          <Typography variant="h6" component="h3">{text('患者评估与随访依据','Assessments and visits')}</Typography>
          <Box sx={{ display: 'grid', gap: 1.25, gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' } }}>
            <Button variant="outlined" startIcon={<FolderShared />} component={Link} to={destinations.chart} state={journeyState}>
              {text('核对患者病历','Review patient chart')}
            </Button>
            <Button variant="outlined" startIcon={<Assignment />} component={Link} to={destinations.assessment} state={journeyState}>
              {text('查看患者 ICF 评估','View patient ICF assessments')}
            </Button>
            <Button variant="outlined" startIcon={<Forum />} component={Link} to={destinations.visits} state={journeyState}>
              {text('核对随访依据','Review follow-up evidence')}
            </Button>
          </Box>
          {((editing && (snapshot.draft || !snapshot.published_version_id)) || snapshot.published_version_id) && (
            <Stack direction="row" flexWrap="wrap" gap={1.25}>
              {editing && (snapshot.draft || !snapshot.published_version_id) && <Button disabled={pending} startIcon={<EditNote />} variant="contained" onClick={() => setStage('edit')}>
                {snapshot.draft ? text('继续编辑草稿','Continue editing') : text('开始编辑草稿','Start editing')}
              </Button>}
              {snapshot.published_version_id && <Button disabled={pending} variant={snapshot.draft ? "outlined" : "contained"} startIcon={<FitnessCenter />} onClick={() => setStage('progress')}>
                {text('查看执行与核验','Review training')}
              </Button>}
            </Stack>
          )}
        </Stack>}
        {stage === 'followup' && <Stack alignItems="flex-start" spacing={1}>
          <Typography component="h3" variant="h6">{text('随访与复评准备','Prepare for follow-up')}</Typography>
          <Button variant="contained" component={Link} to={destinations.visits} state={journeyState}>
            {text('安排或审阅随访','Schedule or review visits')}
          </Button>
          <Button onClick={() => setStage('completion')}>{text('查看复评与结案条件','Check completion requirements')}</Button>
        </Stack>}
        {stage === 'completion' && <Stack spacing={1} alignItems="flex-start">
          <Typography>{!snapshot.published_version_id
            ? text('当前无发布版本，暂不能办理结案。','There is no active publication to complete.')
            : text('核对发布后的末次复评和训练周期验收。方案由负责医生签认，疗程结局另行确认。','Check the final reassessment and training cycles. The responsible doctor signs off the plan separately from the episode outcome.')}</Typography>
          <Button component={Link} to={destinations.visits} state={journeyState}>
            {text('查看患者随访与复评','View visits and reassessments')}
          </Button>
        </Stack>}

        {snapshot.draft && <ContraindicationNotice report={snapshot.draft.contraindication_findings} />}
        {snapshot.signature && <SignatureRecord signature={snapshot.signature} />}
        {snapshot.published_generation && <Alert severity="info">
          {uiLabel('已发布版本的临床规则依据')}
          <Stack spacing={0.5}>
            {snapshot.published_generation.rules.map(rule => <span key={rule.id}>
              {uiLabel(interventionLabels[rule.intervention_type])} · {rule.clinical_reference}
            </span>)}
          </Stack>
        </Alert>}
        {snapshot.published_source_review_required && <Alert severity="warning">
          {uiLabel('已发布版本所依据的随访或答卷发生变化。请在随访工作台复核后重新起草，或按临床判断撤回现行版本。')}
        </Alert>}
        {!editing && (stage === 'basis' || stage === 'edit') && <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          {snapshot.published && <Button disabled={pending} onClick={() => { setForm(contentForm(snapshot.published!.content)); setItems(snapshot.published!.items); setEditing(true); setStage('edit'); changed(); }}>{uiLabel("以当前发布内容起草")}</Button>}
          <Button disabled={pending} onClick={() => { setForm(emptyContent()); setItems([]); setEditing(true); setStage('edit'); changed(); }}>{uiLabel("建立空白草稿")}</Button>
        </Stack>}
        {editing && <>
          {stage === 'basis' && <>
          {snapshot.draft?.generation_basis && <Alert severity="info">
            {uiLabel(snapshot.draft.comprehensive_generation ? '已按临床签认规则生成' : 'AI 辅助草稿')} · {uiLabel('随访修订')} {snapshot.draft.generation_basis.version}
            {snapshot.draft.generation_basis.response_revision != null &&
              <> · {uiLabel('答卷修订')} {snapshot.draft.generation_basis.response_revision}</>}
            {' · '}{uiLabel('随访编号')} {snapshot.draft.generation_basis.followup_id}
          </Alert>}
          {snapshot.draft?.comprehensive_generation && <Alert severity="info">
            <Stack spacing={0.5}>
              {snapshot.draft.comprehensive_generation.rules.map(rule => <span key={rule.id}>
                {uiLabel(interventionLabels[rule.intervention_type])} · {rule.clinical_reference}
              </span>)}
              {!!snapshot.draft.comprehensive_generation.missing_categories.length && <span>
                {uiLabel('生成时未匹配规则，请核对是否需要补充')} · {snapshot.draft.comprehensive_generation.missing_categories
                  .map(category => uiLabel(interventionLabels[category])).join('、')}
              </span>}
            </Stack>
          </Alert>}
          {(!items.length || snapshot.draft?.generation_basis) && <Box>
            <Button variant="outlined" disabled={pending || needsReload} onClick={() => {
              setGenerationOpen(value => !value); setReplaceGenerated(false);
            }}>{generationOpen ? uiLabel('收起生成设置') : uiLabel(isDoctor ? '按已审阅依据生成草稿' : 'AI 辅助生成运动草稿')}</Button>
          </Box>}
          {generationOpen && <Stack spacing={1}>
            {isDoctor && <TextField select label={uiLabel('生成方式')} value={generationMode} disabled={pending || needsReload}
              onChange={event => setGenerationMode(event.target.value as 'comprehensive' | 'exercise')}>
              <MenuItem value="comprehensive">{uiLabel('临床签认规则 · 饮食、运动、用药、心理')}</MenuItem>
              <MenuItem value="exercise">{uiLabel('AI 辅助运动候选')}</MenuItem>
            </TextField>}
            <GenerationContext key={reload} planId={plan._id} patientId={plan.patient_id} draftGoal={form.goal}
              disabled={pending || needsReload} onUse={goal => {
                setForm(current => current.goal.trim() ? current : { ...current, goal });
                changed();
              }} />
            {basisError && <Alert severity="warning">{basisError}</Alert>}
            {!generationBasis && !basisError && <CircularProgress size={24} aria-label={uiLabel('正在读取依据')} />}
            {generationBasis && <Alert severity="info">
              {generationBasis.visit_name || generationBasis.visit_code || generationBasis.visit_type || uiLabel('已审阅随访')}
              {generationBasis.reviewed_at && <> · {uiLabel('审阅时间')} {dateText(generationBasis.reviewed_at)}</>}
              {' · '}{uiLabel('随访修订')} {generationBasis.basis.version}
              {generationBasis.basis.response_revision != null &&
                <> · {uiLabel('答卷修订')} {generationBasis.basis.response_revision}</>}
              {' · '}{uiLabel('随访编号')} {generationBasis.basis.followup_id}
            </Alert>}
            {generationMode === 'comprehensive' && isDoctor && generationBasis &&
              <ReviewedDraftRules key={generationBasis.basis.review_id} basis={generationBasis} disabled={pending || needsReload} />}
            {generationMode === 'exercise' && <TextField label={uiLabel('已审阅随访的去标识摘要')} value={reviewedSummary} fullWidth multiline minRows={2}
              disabled={pending || needsReload || !generationBasis} inputProps={{ maxLength: 2000 }}
              onChange={event => setReviewedSummary(event.target.value)}
              helperText={uiLabel('仅向模型提供你填写的去标识摘要。不填写姓名、证件号、联系方式或原始答卷。系统记录所用随访版本。')} />}
            {items.length > 0 && <FormControlLabel
              control={<Checkbox checked={replaceGenerated} onChange={event => setReplaceGenerated(event.target.checked)} />}
              label={uiLabel('确认用新候选替换当前草稿的全部干预项')} />}
            {generationIssue && <Typography role="status" variant="body2" color="text.secondary">
              {uiLabel(generationIssue)}{text('可在“继续编辑草稿”中补充。', 'Complete these in the draft editor.')}
            </Typography>}
            <Box><Button variant="contained" disabled={pending || needsReload || !!generationIssue || !generationBasis || (items.length > 0 && !replaceGenerated)
              || (generationMode === 'exercise' ? !reviewedSummary.trim() : !generationBasis.matching_definition?.questions.length)}
              onClick={generate}>{uiLabel('生成待审核候选')}</Button></Box>
          </Stack>}
          {!snapshot.draft && !!snapshot.published_version_id && <Box><Button variant="contained" onClick={() => setStage('edit')}>{uiLabel('继续编辑草稿')}</Button></Box>}
          </>}
          {stage === 'edit' && <>
          <Paper variant="outlined" sx={{ p: 1.5, borderRadius: 'var(--radius-inset)', bgcolor: dirty ? 'warning.light' : 'background.default', borderColor: dirty ? 'warning.light' : 'divider' }}>
            <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ sm: 'center' }} justifyContent="space-between" gap={1.5} flexWrap="wrap">
              <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
                <Chip size="small" color={dirty ? 'warning' : 'success'} label={dirty ? uiLabel('有未保存修改') : uiLabel('草稿已保存')} />
                <Typography variant="body2" color="text.secondary">
                  {items.length} {uiLabel('项干预')}
                </Typography>
              </Stack>
              <Stack direction="row" spacing={1} flexWrap="wrap">
                <Button size="small" variant="contained" disabled={pending || needsReload} onClick={save}>{uiLabel("保存医护草稿")}</Button>
                {!dirty && snapshot.draft && items.length > 0 && (
                  <Button size="small" variant="outlined" disabled={pending || needsReload} onClick={() => setStage('publish')}>
                    {uiLabel('前往确认发布')} ›
                  </Button>
                )}
              </Stack>
            </Stack>
          </Paper>
          <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ sm: 'center' }} justifyContent="space-between" gap={1} flexWrap="wrap">
            <Typography variant="h6">{uiLabel("医护草稿")}</Typography>
            <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
              <Typography variant="caption" color="text.secondary">{uiLabel('套用标准模板：')}</Typography>
              {REHAB_PRESET_TEMPLATES.map(preset => (
                <Button key={preset.key} size="small" variant="outlined" disabled={pending || needsReload}
                  onClick={() => applyPresetTemplate(preset.key)}>{uiLabel(preset.label)}</Button>
              ))}
            </Stack>
          </Stack>
          <ClinicalContentFields value={form} disabled={pending || needsReload} onChange={next => { setForm(next); changed(); }} />
          <Typography variant="h6">{uiLabel("干预内容")}</Typography>
          {questionnaireTasksError && <Alert severity="warning">{questionnaireTasksError}</Alert>}
          <Stack spacing={1.5}>
            <Paper component="section" aria-label={uiLabel('干预类型')} variant="outlined" sx={{ p: 1.5, borderRadius: 'var(--radius-panel)' }}>
              <Stack direction="row" flexWrap="wrap" alignItems="center" useFlexGap gap={0.75}>
                <Typography variant="subtitle2" fontWeight={600} sx={{ mr: 0.5 }}>{uiLabel('添加干预')}</Typography>
                {Object.entries(interventionLabels).map(([type, label]) => <Button key={type} size="small"
                  disabled={pending || needsReload || items.length >= 200} onClick={() => addItem(type as DraftItem['intervention_type'])}>
                  {type === 'questionnaire' ? uiLabel('添加问卷练习') : `${uiLabel('添加')}${uiLabel(label)}${uiLabel('干预')}`}
                </Button>)}
                <Button size="small" variant="outlined" disabled={pending || needsReload || items.length >= 200}
                  onClick={() => setRecommendOpen(true)}>
                  {uiLabel('智能推荐动作')}
                </Button>
              </Stack>
            </Paper>
            <Dialog open={recommendOpen} onClose={() => setRecommendOpen(false)} fullScreen={isMobile} maxWidth="md" fullWidth>
              <DialogTitle>{uiLabel('智能推荐训练动作')}</DialogTitle>
              <DialogContent dividers>
                <ExerciseRecommendation patientId={plan.patient_id} onAddExercises={addRecommendedExercises} />
              </DialogContent>
              <DialogActions>
                <Button onClick={() => setRecommendOpen(false)}>{uiLabel('关闭')}</Button>
              </DialogActions>
            </Dialog>
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(220px, 260px) minmax(0, 1fr)' }, gap: 2, alignItems: 'start' }}>
              <Paper component="section" aria-label={uiLabel('方案干预顺序')} variant="outlined" sx={editorSidebar}>
                <Typography variant="subtitle1" fontWeight="medium" gutterBottom>{uiLabel('方案内容')} · {items.length}</Typography>
                {items.length === 0 && (
                  <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>
                    {uiLabel('请先点击上方按钮添加干预细项。')}
                  </Typography>
                )}
                <Stack spacing={1}>
                  {items.map((item, index) => <Box key={item.item_id || `new-${index}`} sx={{ bgcolor: !isMobile && selectedItem === index ? 'var(--rehab-accent-soft)' : 'var(--rehab-surface-container)', borderRadius: 'var(--radius-control)', p: 0.75 }}>
                    <Button fullWidth disabled={pending || needsReload} aria-pressed={!isMobile && selectedItem === index}
                      onClick={() => { setSelectedItem(index); if (isMobile) setMobileEditorOpen(true); }}
                      sx={{ textAlign: 'left', justifyContent: 'space-between', gap: 1, overflowWrap: 'anywhere' }}>
                      <Box component="span" sx={{ minWidth: 0 }}>{index + 1}. {item.name || uiLabel(`未命名${interventionLabels[item.intervention_type]}`)}</Box>
                      <Stack direction="row" spacing={0.25} alignItems="center" flexShrink={0}>
                        <Chip size="small" label={uiLabel(interventionLabels[item.intervention_type])} />
                        {isMobile && <ChevronRight fontSize="small" color="action" />}
                      </Stack>
                    </Button>
                    <Stack direction="row" spacing={0.5} flexWrap="wrap">
                      <Button size="small" disabled={pending || needsReload || index === 0} onClick={() => moveItem(index, -1)} aria-label={`${uiLabel('上移')}${item.name || interventionLabels[item.intervention_type]}`}>{uiLabel('上移')}</Button>
                      <Button size="small" disabled={pending || needsReload || index === items.length - 1} onClick={() => moveItem(index, 1)} aria-label={`${uiLabel('下移')}${item.name || interventionLabels[item.intervention_type]}`}>{uiLabel('下移')}</Button>
                      <Button size="small" disabled={pending || needsReload || items.length >= 200} onClick={() => duplicateItem(index)} aria-label={`${uiLabel('复制')}${item.name || interventionLabels[item.intervention_type]}`}>{uiLabel('复制')}</Button>
                    </Stack>
                  </Box>)}
                </Stack>
              </Paper>
              {!isMobile && (
                <Box component="section" aria-label={uiLabel('干预配置')} sx={{ minWidth: 0 }}>
                  {items[selectedItem] ? <InterventionEditor key={items[selectedItem].item_id || `new-${selectedItem}`}
                    item={items[selectedItem]} index={selectedItem} library={library} isDoctor={isDoctor}
                    questionnaireTasks={questionnaireTasks} questionnaireTasksLoading={questionnaireTasksLoading} onCreateQuestionnaire={targetIndex => {
                      setQuestionnaireTargetIndex(targetIndex); setQuestionnaireDialogOpen(true);
                    }} disabled={pending || needsReload}
                    onVideoUploading={uploading => { if (alive.current) setPending(uploading); }}
                    change={next => { setItems(value => value.map((entry, position) => position === selectedItem ? next : entry)); changed(); }}
                    remove={() => {
                      setItems(value => value.filter((_, position) => position !== selectedItem));
                      setSelectedItem(Math.max(0, Math.min(selectedItem, items.length - 2))); changed();
                    }} /> : <Paper variant="outlined" sx={{ p: 2 }}>
                      <Typography variant="subtitle1">{uiLabel('干预配置')}</Typography>
                      <Typography variant="body2" color="text.secondary">{uiLabel('请选择干预项目')}</Typography>
                    </Paper>}
                </Box>
              )}
            </Box>
            {isMobile && (
              <Dialog
                fullScreen
                open={mobileEditorOpen && Boolean(items[selectedItem])}
                onClose={() => setMobileEditorOpen(false)}
                aria-label={uiLabel('编辑方案细项')}
              >
                <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, py: 1.25, px: 1.5, borderBottom: 1, borderColor: 'divider' }}>
                  <Button startIcon={<ArrowBack />} onClick={() => setMobileEditorOpen(false)} sx={{ minWidth: 0, px: 1 }}>
                    {uiLabel('返回列表')}
                  </Button>
                  <Typography variant="subtitle2" fontWeight={700} noWrap sx={{ flex: 1, textAlign: 'center' }}>
                    {selectedItem + 1}. {items[selectedItem]?.name || (items[selectedItem] ? uiLabel(`未命名${interventionLabels[items[selectedItem].intervention_type]}`) : '')}
                  </Typography>
                  <Button variant="contained" size="small" onClick={() => setMobileEditorOpen(false)}>
                    {uiLabel('完成')}
                  </Button>
                </DialogTitle>
                <DialogContent sx={{ p: 2, bgcolor: 'background.default' }}>
                  {items[selectedItem] && (
                    <InterventionEditor key={items[selectedItem].item_id || `mobile-${selectedItem}`}
                      item={items[selectedItem]} index={selectedItem} library={library} isDoctor={isDoctor}
                      questionnaireTasks={questionnaireTasks} questionnaireTasksLoading={questionnaireTasksLoading} onCreateQuestionnaire={targetIndex => {
                        setQuestionnaireTargetIndex(targetIndex); setQuestionnaireDialogOpen(true);
                      }} disabled={pending || needsReload}
                      onVideoUploading={uploading => { if (alive.current) setPending(uploading); }}
                      change={next => { setItems(value => value.map((entry, position) => position === selectedItem ? next : entry)); changed(); }}
                      remove={() => {
                        setItems(value => value.filter((_, position) => position !== selectedItem));
                        setSelectedItem(Math.max(0, Math.min(selectedItem, items.length - 2)));
                        setMobileEditorOpen(false);
                        changed();
                      }} />
                  )}
                </DialogContent>
              </Dialog>
            )}
          </Stack>
          <Stack direction="row" spacing={1.5} flexWrap="wrap">
            <Button variant="contained" disabled={pending || needsReload} onClick={save}>{uiLabel("保存医护草稿")}</Button>
            {!dirty && snapshot.draft && items.length > 0 && (
              <Button variant="outlined" disabled={pending || needsReload} onClick={() => setStage('publish')}>
                {uiLabel('前往确认发布')} ›
              </Button>
            )}
          </Stack>
          </>}
          {snapshot.published?.training_today && <Typography role="status">
            已发布方案 · 今日训练已提交 {snapshot.published.training_today.submitted}/{snapshot.published.training_today.total}
          </Typography>}
          {stage === 'publish' && <>
          <Paper variant="outlined" sx={{ p: { xs: 2, sm: 2.5 }, borderRadius: 'var(--radius-panel)' }}>
            <Stack spacing={1.75}>
              <Typography variant="h6">{uiLabel("确认发布给患者（医护签署）")}</Typography>
              {replacing && <Alert severity="warning">
                <Typography fontWeight={600}>旧版训练安排</Typography>
                {previousTraining.map(item => <Typography key={item.item_id} variant="body2">
                  {item.name} · {item.training_slots?.map(t => t.replace('T', ' ')).join('、')}
                </Typography>)}
                <Typography variant="body2">发布后将立即替换未提交的场次。患者可能已开始训练或正在上传，请先与患者核对。已交记录仍归原版本。</Typography>
                <FormControlLabel control={<Checkbox checked={replaceTraining} disabled={pending || dirty || !isDoctor || needsReload}
                  onChange={event => setReplaceTraining(event.target.checked)} />} label="我已核对进行中的训练，可以替换未提交的场次" />
              </Alert>}
              {scheduled && <Alert severity={incompleteSchedule || !isDoctor ? 'warning' : 'info'}>
                {patientName} · 草稿第 {snapshot.draft?.version_no} 版 · {trainingBoundary(form.start_date)} 至 {form.end_date ? trainingBoundary(form.end_date) : '待填结束时间'} · 共 {items.reduce((n, item) => n + (item.training_slots?.length ?? 0), 0)} 次训练（北京时间）
                {!isDoctor ? '。定时训练须由医生签发。' : incompleteSchedule ? '。请补齐结束日期、每项运动的场次和执行说明。' :
                  ''}
              </Alert>}
              <Typography fontWeight={600}>{form.name} · {items.length} {uiLabel('项干预')}</Typography>
              <Stack spacing={0.75}>
                {items.map((item, i) => {
                  const times = doseTimes(item.medication_fields?.daily_dose_times);
                  return <Stack key={item.item_id || i} direction="row" spacing={1} alignItems="center" flexWrap="wrap">
                    <Chip size="small" label={uiLabel(interventionLabels[item.intervention_type])} />
                    <Typography variant="body2">{item.name}{item.training_slots?.length ? ' · ' + item.training_slots.map(t => t.replace('T', ' ')).join('、') : ''}{times.length > 0 && ` · ${uiLabel('每天（北京时间）')} ${times.join('、')}`}</Typography>
                  </Stack>;
                })}
              </Stack>
              {(!snapshot.draft || dirty) && <Alert severity="info" action={<Button onClick={() => setStage('edit')}>{uiLabel('编辑草稿')}</Button>}>{uiLabel('请先保存当前草稿。')}</Alert>}
              <FormControlLabel control={<Checkbox checked={confirmed} disabled={pending || dirty || !snapshot.draft || needsReload}
                onChange={event => setConfirmed(event.target.checked)} />} label={uiLabel("我已核对以上完整方案和干预内容，确认发布给患者")} />
              <TextField label={uiLabel("确认说明")} multiline minRows={2} value={note} disabled={pending || needsReload} inputProps={{ maxLength: 2000 }} onChange={event => setNote(event.target.value)} />
              {declaration?.declaration && <Box sx={{ p: 2, borderRadius: 'var(--radius-inset)', bgcolor: 'background.default' }}>
                <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  {uiLabel("签署声明")}{declaration.status ? `（${declaration.status}）` : ''}：{declaration.declaration}</Typography>
              </Box>}
              <FormControlLabel control={<Checkbox checked={declarationAcknowledged} disabled={pending || dirty || !snapshot.draft || needsReload}
                onChange={event => setDeclarationAcknowledged(event.target.checked)} />}
                label={declaration?.declaration ? '我已阅读并同意以上签署声明' : '我确认本次发布并同意随版本保存签署声明'} />
              {needsMedicationReview && <FormControlLabel label={uiLabel('我已核对当前处方、过敏史和用药执行安排')}
                control={<Checkbox checked={medicationReconciled} disabled={pending || dirty || needsReload || !isDoctor}
                  onChange={event => setMedicationReconciled(event.target.checked)} />} />}
              <Box><Button variant="contained" disabled={pending || needsReload || unsaved || !snapshot.draft || !items.length
                || incompleteSchedule || (replacing && !replaceTraining) || (scheduled && !isDoctor) || !confirmed || !declarationAcknowledged || !note.trim() || (needsMedicationReview && !medicationReconciled)
                || ((!!snapshot.draft.comprehensive_generation || requiresDoctorForDoseTimes) && !isDoctor)} onClick={publish}>{uiLabel("确认并签署发布方案")}</Button></Box>
              {requiresDoctorForDoseTimes && !isDoctor && <Typography variant="body2" color="warning.main">{uiLabel('逐次用药时点须由医生签发。')}</Typography>}
            </Stack>
          </Paper>
          </>}
        </>}
        {stage === 'publish' && completionNote && <Alert severity="warning">
          {text('结案内容尚未提交。发布新版本或停止患者查看前，请先在复评结案中处理或清空结论。','Resolve or clear the unsaved conclusion before replacing or withdrawing this version.')}
        </Alert>}
        {stage === 'publish' && !editing && <Typography>{text('暂无待发布的草稿。修改方案请先编辑并保存草稿。','Save a new draft before publishing changes.')}</Typography>}
        {stage === 'publish' && snapshot.published_version_id && <Box>
          <Button onClick={() => setStage('completion')}>{text('转到复评结案','Go to reassessment')}</Button>
        </Box>}
        {isDoctor && snapshot.published_version_id &&
          <Box hidden={stage !== 'completion'}>
            <PlanCompletion key={snapshot.published_version_id} planId={plan._id} publicationId={snapshot.published_version_id}
              patientId={plan.patient_id} startDate={snapshot.published?.content.start_date ?? undefined}
              disabled={pending || dirty || loading || needsReload}
              active={stage === 'completion'} note={completionNote} onNote={value => setCompletionDraft({ publication: snapshot.published_version_id!, note: value })}
              onPending={setPending} onReviewCycles={() => setStage('progress')}
              onCompleted={() => { setCompletionDraft({ publication: '', note: '' }); setReload(value => value + 1); onChanged(); }} />
          </Box>}
        {stage === 'publish' && snapshot.published_version_id && <>
          <Paper variant="outlined" sx={{ p: { xs: 2, sm: 2.5 }, borderRadius: 'var(--radius-panel)', borderColor: 'error.light', bgcolor: 'background.paper' }}>
            <Stack spacing={1.5}>
              <Typography variant="h6" color="error.main">{uiLabel("停止患者查看")}</Typography>
              <Typography variant="body2" color="text.secondary">{uiLabel("撤回、取消或归档后，患者立即不能查看该方案，历史记录仍保留。")}</Typography>
              <TextField select label={uiLabel("处理方式")} value={withdrawAction} disabled={pending || needsReload} onChange={event => setWithdrawAction(event.target.value as typeof withdrawAction)}>
                <MenuItem value="withdraw">{uiLabel("撤回发布")}</MenuItem><MenuItem value="cancel">{uiLabel("取消方案")}</MenuItem><MenuItem value="archive">{uiLabel("归档方案")}</MenuItem>
              </TextField>
              <TextField label={uiLabel("处理原因")} multiline minRows={2} value={reason} disabled={pending || needsReload} inputProps={{ maxLength: 2000 }} onChange={event => setReason(event.target.value)} />
              <Box><Button variant="outlined" color="error" disabled={pending || needsReload || !!completionNote || !reason.trim()} onClick={withdraw}>{uiLabel("确认停止患者查看")}</Button></Box>
            </Stack>
          </Paper>
        </>}
        </>}
        {!progress && stage === 'progress' && !snapshot.published?.completion && <Stack direction="row" flexWrap="wrap" gap={1}>
          <Button onClick={() => setStage('followup')}>{text('准备患者随访','Prepare follow-up')}</Button>
          <Button onClick={() => setStage('completion')}>{text('核对复评与结案条件','Check completion requirements')}</Button>
        </Stack>}
        {(stage === 'progress' || snapshot.published?.completion) && <>{feedbackId && <Button onClick={showAllFeedback}>{uiLabel('查看此方案全部训练反馈')}</Button>}
        {!progress && cycles}
        <FeedbackList isDoctor={isDoctor} panels={progress && !feedbackId ? {
          cycles,
          reports: <Stack spacing={2}>
            <Stack direction="row" gap={1} flexWrap="wrap">
              <Button component={Link} startIcon={<FolderShared />} to={destinations.chart} state={journeyState}>核对患者病历</Button>
              <Button component={Link} startIcon={<Assignment />} to={destinations.assessment} state={journeyState}>{text('核对 ICF 评估','Review ICF')}</Button>
            </Stack>
            <RehabReports context={{planId:plan._id,patientId:plan.patient_id,role:isDoctor ? 'doctor' : 'health_manager'}} />
          </Stack>,
        } : undefined} onReviewState={setFeedbackState} feedbackId={feedbackId} key={`${plan._id}:${snapshot.published_version_id}`} planId={plan._id} publication={snapshot.published}
          refreshCycles={() => setCycleRefresh(value => value + 1)} /></>}
        {progress && <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1} sx={{borderTop:1,borderColor:'divider',pt:2, '& > a':{flex:{xs:'1 1 42%',sm:'0 1 auto'}}, '& > a.MuiButton-contained':{flexBasis:{xs:'100%',sm:'auto'}}}}>
          {feedbackId && <Button component={Link} to={destinations.assessment} state={journeyState}>{text('核对 ICF 评估','Review ICF')}</Button>}
          <Button component={Link} to={planReturn(patientId, journeyState.planContext) || destinations.plan} state={journeyState}>
            {text('返回康复方案', 'Return to plan')}
          </Button>
          <Button component={Link} to={destinations.visits} state={journeyState}>{text('查看患者随访','Patient visits')}</Button>
        {!snapshot.published?.completion && <Button variant="contained" component={Link} sx={{width:{xs:'100%',sm:'auto'},ml:{sm:'auto'}}}
          to={'/app/rehab-plans?' + new URLSearchParams({patientId, planId, stage:'followup'})} state={journeyState}>
          {text('继续办理随访与复评','Continue to follow-up and reassessment')}
        </Button>}

        </Stack>}
      </>}
    </Stack>
    <Dialog open={Boolean(pendingLocalExit) || blocker.state === 'blocked'} onClose={keepEditing} aria-labelledby="discard-plan-draft-title">
      <DialogTitle id="discard-plan-draft-title">{pending ? text('操作进行中', 'Operation in progress') : cycleState === 'editing' ? text('有未提交的训练周期修改','Unsaved cycle changes') : reviewState === 'editing' ? text('有未提交的核验意见','Unsaved review notes') : completionNote ? text('有未提交的结案内容', 'Unsaved completion note') : text('草稿有未保存的修改', 'Draft changes are unsaved')}</DialogTitle>
      <DialogContent>{pending ? text('请等待当前操作完成后再离开。', 'Wait for the current operation to finish before leaving.') : cycleState === 'editing' ? text('离开将丢失本次周期修改及未提交的核验记录。','Leaving discards cycle changes and unsaved reviews.') : reviewState === 'editing' ? text('离开将丢失核验意见及其他未保存的修改。','Leaving discards your review notes and other unsaved edits.') : completionNote ? text('离开将丢失结案内容及其他未保存的修改。','Leaving discards the completion note and other unsaved edits.') : text('你可以继续编辑并保存草稿，或放弃本次修改。', 'Keep editing to save your draft, or discard these changes.')}</DialogContent>
      <DialogActions>
        <Button autoFocus onClick={keepEditing}>{text('继续编辑', 'Keep editing')}</Button>
        <Button color="error" disabled={pending} onClick={discardChanges}>{text('放弃修改', 'Discard changes')}</Button>
      </DialogActions>
    </Dialog>
    <PatientSelfTaskCreateDialog open={questionnaireDialogOpen} patientId={plan.patient_id} planId={plan._id} onClose={() => setQuestionnaireDialogOpen(false)} onCreated={task => {
      setQuestionnaireTasks(value => [...value.filter(entry => entry.id !== task.id), task]);
      setItems(value => value.map((entry, index) => index === questionnaireTargetIndex ? {
        ...entry, intervention_type: 'questionnaire', name: patientQuestionnaireTitle(task),
        questionnaire_task_id: task.id, questionnaire_phase: entry.questionnaire_phase || null,
        questionnaire_status: task.status,
      } : entry));
      setQuestionnaireDialogOpen(false); setQuestionnaireTasksRevision(value => value + 1); changed(); setMessage('问卷任务已加入编辑中的方案，发布后才会分配给患者。');
    }} />
    {historyOpen && (
      <PlanVersionHistoryDialog planId={plan._id} open={historyOpen} onClose={() => setHistoryOpen(false)} />
    )}
  </Paper>;
}

function PlanStatus({ plan }: { plan: ClinicalPlan }) {
  const { label, text } = useInterface();
  if (plan.status === 'completed') return <Chip size="small" label={label('已结案')} />;
  if (plan.status === 'archived') return <Chip size="small" label={label('已归档')} />;
  if (plan.status === 'cancelled' || plan.status === 'canceled') return <Chip size="small" label={label('已取消')} />;
  const draft = plan.active_draft_version_id || (!plan.published_version_id && plan.status === 'draft');
  return <>
    {plan.published_version_id ? <Chip size="small" color="success" label={label('已发布')} />
      : plan.has_publication_history ? <Chip size="small" label={text('已撤回','Withdrawn')} />
      : !draft && <Chip size="small" label={plan.published_version_id === null || plan.has_publication_history === false
        ? text('未发布','Unpublished') : label('需核对发布状态')} />}
    {draft && <Chip size="small" color="info" label={text('草稿','Draft')} />}
  </>;
}

function PatientWorkspace({ actor, patient, progress, initialPlanId, startCreating, heading }: {
  actor: Actor; patient: PatientOption; progress: boolean; initialPlanId?: string; startCreating?: boolean; heading?: React.ReactNode;
}) {
  const { label: uiLabel } = useInterface();
  const [plans, setPlans] = useState<ClinicalPlan[]>([]);
  const [morePlans, setMorePlans] = useState(false);
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const rawPage = Number(params.get('page'));
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage - 1 : 0;
  const setPage = useCallback((update: (value: number) => number) => {
    const next = new URLSearchParams(params);
    next.set('page', String(update(page) + 1)); setParams(next, {state:location.state});
  }, [params, page, setParams, location.state]);
  const selectPlan = (plan: ClinicalPlan | null) => {
    const next = new URLSearchParams(params); next.delete('create'); next.delete('feedbackId'); next.delete('stage');
    if (plan) next.set('planId', plan._id); else next.delete('planId');
    if (plan) setSelected(plan);
    const origin = location.state?.taskOrigin;
    // Carry the queue position across the draft's first assigned ID, never across patients.
    const state = origin?.queue === 'preparation' && taskReturn(actor, patient.id, initialPlanId ?? null, origin)
      ? { ...location.state, taskOrigin: { ...origin, planId: plan?._id } } : location.state;
    setParams(next, {replace: !plan || startCreating, state});
  };
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<ClinicalPlan | null>(null);
  // T77 方案版本历史入口：按方案查看版本快照与差异
  const [versionHistoryPlan, setVersionHistoryPlan] = useState<ClinicalPlan | null>(null);
  const [creating, setCreating] = useState(Boolean(startCreating));
  const closeCreate = () => {
    if (pending) return;
    setCreating(false);
    if (startCreating) {
      const next = new URLSearchParams(params);
      next.delete('create');
      setParams(next, { replace: true, state: location.state });
    }
  };
  const [form, setForm] = useState(emptyContent);
  const [pending, setPending] = useState(false);
  const [createError, setCreateError] = useState('');
  const [sourceNote, setSourceNote] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [deepLinkError, setDeepLinkError] = useState('');
  const showList = !initialPlanId || Boolean(deepLinkError);
  useEffect(() => {
    if (!showList) return;
    const controller = new AbortController(); setPlans([]); setMorePlans(false); setLoading(true); setError('');
    api.plans(patient.id, page * LIMIT, LIMIT + 1, controller.signal).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!Array.isArray(data) || data.some(plan => plan.patient_id !== patient.id || !plan._id)) throw new Error('invalid plan scope');
      if (!data.length && page) { setPage(() => 0); return; }
      setPlans(data.slice(0, LIMIT));
      setMorePlans(data.length > LIMIT);
    }).catch(failure => { if (!controller.signal.aborted) setError(workbenchError(failure, '方案列表加载失败，请重试。')); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [patient.id, page, reload, showList, setPage]);
  useEffect(() => {
    setDeepLinkError('');
    if (!initialPlanId) { setSelected(null); return; }
    const controller = new AbortController();
    api.get(initialPlanId, controller.signal).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (data._id !== initialPlanId || data.patient_id !== patient.id) throw new Error('invalid plan scope');
      setSelected(data);
    }).catch(failure => {
      if (!controller.signal.aborted) setDeepLinkError(workbenchError(failure, '方案读取失败，请从列表打开。'));
    });
    return () => controller.abort();
  }, [initialPlanId, patient.id]);
  const create = async () => {
    let body;
    try { body = contentPayload(form); } catch (failure) { setCreateError((failure as Error).message); return; }
    setPending(true); setCreateError('');
    try {
      const { data } = await api.create(patient.id, body);
      if (!alive.current) return;
      if (!data._id || data.patient_id !== patient.id) throw new Error('invalid creation response');
      setCreating(false); selectPlan(data); setReload(value => value + 1);
    } catch (failure) {
      if (!alive.current) return;
      const status = (failure as { response?: { status?: number } })?.response?.status;
      if (!status || status >= 500) { setUncertain(true); setCreateError('保存结果未确认。请关闭窗口并刷新列表核查，避免重复创建。'); }
      else setCreateError(workbenchError(failure, '方案创建失败，请检查输入。'));
    } finally { if (alive.current) setPending(false); }
  };
  const verifiedPlan = initialPlanId && selected?._id === initialPlanId ? selected : null;
  const journey = usePlanJourney(actor, patient.id, verifiedPlan?._id ?? null, progress);
  const tabs = <PatientNavigation role={actor.role} patient={patient} state={journey} tab={progress ? 'progress' : 'plan'} />;
  if (verifiedPlan) {
    return <>{tabs}{heading}<PlanEditor actor={actor} key={verifiedPlan._id} plan={verifiedPlan} patientName={patient.name} progress={progress} isDoctor={actor.role === 'doctor'}
      onClose={() => selectPlan(null)} onChanged={() => setReload(value => value + 1)} /></>;
  }
  if (initialPlanId && !deepLinkError) return <>{tabs}{heading}<CircularProgress aria-label={uiLabel('正在读取方案')} /></>;
  return <>{tabs}<Stack spacing={2}>
    {heading}
    <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" spacing={1}>
      <Typography variant="h6">{uiLabel('康复方案')}</Typography>
      <Stack direction="row" spacing={1}><Button startIcon={<Refresh />} onClick={() => setReload(value => value + 1)} disabled={loading}>{uiLabel("刷新列表")}</Button>
        {!progress && <Button startIcon={<Add />} variant="contained" onClick={() => { setForm(emptyContent()); setSourceNote(''); setUncertain(false); setCreateError(''); setCreating(true); }}>{uiLabel("新建方案草稿")}</Button>}</Stack>
    </Stack>
    {loading && <CircularProgress size={24} aria-label={uiLabel("正在加载方案列表")} />}{error && <Alert severity="error">{error}</Alert>}
    {deepLinkError && <Alert severity="error">{deepLinkError}</Alert>}
    {!loading && !error && !plans.length && <Alert severity="info">{uiLabel("该患者暂无康复方案。")}</Alert>}
    {plans.map(plan => <Card variant="outlined" key={plan._id}><CardContent><Stack spacing={1}>
      <Stack direction="row" gap={1} flexWrap="wrap" alignItems="center">
        <Typography variant="h6" sx={{overflowWrap:'anywhere'}}>{plan.name}</Typography>
        <PlanStatus plan={plan} />
      </Stack>
      {plan.goal && <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{plan.goal}</Typography>}
      {plan.description && <Typography color="text.secondary" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{plan.description}</Typography>}
      <Stack direction="row" gap={1} flexWrap="wrap"><Button variant="contained" startIcon={<FactCheck />} onClick={() => selectPlan(plan)}>{progress ? uiLabel("查看训练反馈与周期") : uiLabel("管理方案")}</Button>
        {!progress && <Button startIcon={<History />} onClick={() => setVersionHistoryPlan(plan)}>{uiLabel("版本历史")}</Button>}</Stack>
    </Stack></CardContent></Card>)}
    {(page > 0 || morePlans) && <Stack direction="row" spacing={2} alignItems="center" justifyContent="flex-end">
      <Button disabled={loading || !page} onClick={() => setPage(value => value - 1)}>{uiLabel("上一页")}</Button><Typography>第 {page + 1} 页</Typography>
      <Button disabled={loading || !morePlans} onClick={() => setPage(value => value + 1)}>{uiLabel("下一页")}</Button>
    </Stack>}
    {versionHistoryPlan && (
      <PlanVersionHistoryDialog
        planId={versionHistoryPlan._id}
        open={!!versionHistoryPlan}
        onClose={() => setVersionHistoryPlan(null)}
      />
    )}
    <Dialog open={creating} fullWidth maxWidth="sm" onClose={closeCreate}>
      <DialogTitle>{uiLabel("新建方案草稿")} · {patient.name}</DialogTitle><DialogContent dividers>
        <Stack spacing={2}>
          <Button disabled={pending || uncertain} onClick={async () => {
            setCreateError('');
            try {
              const { data } = await httpClient.get<{ name: string; description: string; goal: string; missing: string[]; published: boolean }>(`/clinical/patients/${patient.id}/recorded-plan`);
              if (data.published) { setCreateError('已记录资料不能直接发布。'); return; }
              setForm(current => ({ ...current, name: data.name || current.name, description: data.description || current.description, goal: data.goal || current.goal }));
              setSourceNote(data.missing?.length ? `没有写入：${data.missing.join('、')}。这些项留空，需要医护另行核实后再填。` : '已填入档案和已审核报告里的文字。发布前仍需逐项核对。');
            } catch (err) {
              setCreateError(workbenchError(err, '读取已保存的病情和记录失败。'));
            }
          }}>{uiLabel("填入已保存的病情和记录")}</Button>
          {sourceNote && <Alert severity="info">{sourceNote}</Alert>}
          <ClinicalContentFields value={form} onChange={setForm} disabled={pending || uncertain} includePatientInstructions={false} />{createError && <Alert severity="error">{createError}</Alert>}</Stack>
      </DialogContent><DialogActions><Button disabled={pending} onClick={closeCreate}>{uiLabel("关闭")}</Button>
        <Button disabled={pending || uncertain} variant="contained" onClick={create}>{uiLabel("创建草稿并继续配置")}</Button></DialogActions>
    </Dialog>
  </Stack></>;
}

export default function ClinicianPlanWorkbench({ progress = false }: { progress?: boolean }) {
  const { label: uiLabel } = useInterface();
  const actor = useSelector((state: RootState) => state.auth.user);
  if (!actor || !['doctor', 'health_manager'].includes(actor.role)) return <Alert severity="error">{uiLabel("医护方案工作台需要医生或康复治疗师权限。")}</Alert>;
  return <Workspace key={`${actor.id}:${actor.role}:${progress}`} actor={actor} progress={progress} />;
}
function Workspace({ actor, progress }: { actor: Actor; progress: boolean }) {
  const { label: uiLabel, text } = useInterface();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const patientId = searchParams.get('patientId') || '';
  const [picked, setPicked] = useState<PatientOption | null>(null);
  const selected = picked?.id === patientId ? picked : null;
  const scoped = useScopedPatientOption(actor.role, actor.id, selected ? '' : patientId);
  const patient = selected || scoped.data;
  const selectedPlan = searchParams.get('planId');
  const back = taskReturn(actor, patientId, selectedPlan, location.state?.taskOrigin);
  const workspace = usePlanJourney(actor, patientId, selectedPlan, progress);
  const changePatient = (option: PatientOption | null) => {
    const id = option?.id || ''; setPicked(option);
    const next = new URLSearchParams(searchParams);
    const prevPatientId = next.get('patientId') || '';
    if (!id || prevPatientId !== id) {
      next.delete('planId');
      next.delete('page');
      next.delete('stage');
      next.delete('feedbackId');
      if (!id || prevPatientId) next.delete('create');
    }
    if (id) next.set('patientId', id);
    else next.delete('patientId');
    setSearchParams(next, { replace: !!prevPatientId, state: id === prevPatientId ? location.state : null });
  };
  const training = progress && trainingView(searchParams);
  const heading = (
    <WorkspaceHeading mb={0} title={training === 'guidance' ? text('指导训练', 'Guide training')
      : progress ? uiLabel(training === 'review' ? "训练核验" : "康复报告") : uiLabel("康复方案工作台")}>
      {back && <Button component={Link} to={back.to} state={back.state}>
        {back.home ? uiLabel('返回工作台') : location.state?.taskOrigin?.queue === 'preparation'
          ? text('返回准备事项','Back to preparation') : uiLabel('返回任务中心')}
      </Button>}
      {patient && <Button data-navigation="" variant="text" component={Link}
        to={workspace.returnTo} state={workspace}>
        {uiLabel("返回患者工作区")}
      </Button>}
    </WorkspaceHeading>
  );
  return <Box sx={{ width: '100%', minWidth: 0, pb: progress ? { xs: 1, sm: 3 } : 3 }}>
    {patientId && !patient && <PatientNavigation role={actor.role} patient={{ id: patientId, name: '' }}
      state={careRouteState(actor, patientId, location.state?.patientDirectory, location.state?.returnTo)} tab={progress ? 'progress' : 'plan'} />}
    {patient ? (
      <PatientWorkspace key={`${actor.id}:${patient.id}`} actor={actor} patient={patient} progress={progress}
        initialPlanId={searchParams.get('planId') || undefined} startCreating={!progress && searchParams.get('create') === '1'}
        heading={heading} />
    ) : heading}
    <Stack spacing={progress ? 1.5 : 2} sx={{ mt: progress ? 1.5 : 2, '&:empty': { display: 'none' } }}>
      {!progress && !patientId && <EpisodeInbox key={actor.id} actor={actor} />}
      {scoped.loading && <CircularProgress size={24} aria-label={uiLabel("正在加载患者")} />}
      {!!scoped.error && <Alert severity="error" action={<Stack direction="row">
        <Button onClick={scoped.reload}>{uiLabel("重试")}</Button>
        <Button onClick={() => changePatient(null)}>{uiLabel("重新选择患者")}</Button>
      </Stack>}>{workbenchError(scoped.error, '所选患者没有加载成功。')}</Alert>}
      {(!searchParams.has('planId') || !patientId) && <PatientSelect role={actor.role} actorId={actor.id} label={uiLabel("选择已授权患者")}
            value={patient || undefined} onChange={changePatient} sx={{maxWidth:450}} />}
      {!patientId && <PatientDirectoryStart role={actor.role} actorId={actor.id} onChoose={changePatient}
        action={training === 'guidance' ? text('指导训练', 'Guide training') : progress ? text('查看进度', 'View progress') : text('查看方案列表', 'View plans')} />}
    </Stack>
  </Box>;
}
