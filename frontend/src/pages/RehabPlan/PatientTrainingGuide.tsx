import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';

const trainingStages = [
  { id: 'arrangement', label: '查看安排' },
  { id: 'demonstration', label: '跟练示范' },
  { id: 'feedback', label: '记录反馈' },
] as const;

type TrainingStage = typeof trainingStages[number]['id'];

export default function PatientTrainingGuide({ arrangement, videoUrl, imageUrls = [], feedback, feedbackRequest }: {
  arrangement: ReactNode;
  videoUrl?: string | null;
  imageUrls?: string[];
  feedback?: ReactNode;
  feedbackRequest?: string;
}) {
  const { label: uiLabel } = useInterface();
  const guideId = useId();
  const stepButtons = useRef<Partial<Record<TrainingStage, HTMLButtonElement | null>>>({});
  const [stage, setStage] = useState<TrainingStage>('arrangement');
  useEffect(() => {
    if (feedbackRequest) setStage('feedback');
  }, [feedbackRequest]);
  const [videoError, setVideoError] = useState(false);
  const current = stage === 'feedback' && !feedback ? 'arrangement' : stage;
  const stages = feedback ? trainingStages : trainingStages.slice(0, 2);
  const selectStage = (next: TrainingStage) => {
    if (next === 'demonstration' && current !== next) setVideoError(false);
    setStage(next);
    stepButtons.current[next]?.focus();
  };

  return <Stack spacing={1.5}>
    <Stack role="group" aria-label={uiLabel('跟练步骤')} direction="row" useFlexGap flexWrap="wrap"
      sx={{ bgcolor: 'background.default', borderRadius: 'var(--radius-control)', p: 0.5,
        '& button': { flex: '1 1 4.5em', minWidth: 0, px: 0.5, minHeight: 44 } }}>
      {stages.map(step => <Button key={step.id} size="small" aria-current={current === step.id ? 'step' : undefined}
        ref={button => { stepButtons.current[step.id] = button; }}
        aria-controls={`${guideId}-${step.id}`} variant={current === step.id ? 'contained' : 'text'}
        onClick={() => selectStage(step.id)}>{uiLabel(step.label)}</Button>)}
    </Stack>

    <Box id={`${guideId}-arrangement`} hidden={current === 'feedback'}>
      <Stack spacing={1}>
        {arrangement}
        {current === 'arrangement' && <Box><Button variant="contained" size="medium"
          sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
          onClick={() => selectStage('demonstration')}>
          {uiLabel('去看跟练示范')}
        </Button></Box>}
      </Stack>
    </Box>

    <Box id={`${guideId}-demonstration`} hidden={current !== 'demonstration'}>
      {current === 'demonstration' && <Stack spacing={1}>
        {imageUrls.length > 0 && <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
          {imageUrls.map((imgUrl, idx) => (
            <img key={`${imgUrl}-${idx}`} src={imgUrl} alt={uiLabel(`指导图片 ${idx + 1}`)}
              style={{ maxWidth: '100%', maxHeight: 280, borderRadius: 12, objectFit: 'contain' }} />
          ))}
        </Stack>}
        {videoUrl
          ? <video src={videoUrl} controls playsInline preload="none" aria-label={uiLabel('本项指导动作')}
              onError={() => setVideoError(true)} style={{ width: '100%', maxHeight: 320 }} />
          : imageUrls.length === 0 && <Typography variant="body2" color="text.secondary">{uiLabel('本项没有发布指导视频或图片。')}</Typography>}
        {videoError && <Alert severity="warning">{uiLabel('指导视频暂时无法播放，可回看医护发布的文字安排。')}</Alert>}
        {feedback && <Box><Button variant="contained" size="medium"
          sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
          onClick={() => selectStage('feedback')}>{uiLabel('记录本次执行')}</Button></Box>}
      </Stack>}
    </Box>

    {feedback && <Box id={`${guideId}-feedback`} hidden={current !== 'feedback'}>{feedback}</Box>}
  </Stack>;
}
