import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Box, Button, Stack } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';
import FollowAlongStudio from '../../components/common/FollowAlongStudio';

const trainingStages = [
  { id: 'arrangement', label: '查看安排' },
  { id: 'demonstration', label: '跟练示范' },
  { id: 'feedback', label: '记录反馈' },
] as const;

type TrainingStage = typeof trainingStages[number]['id'];

export default function PatientTrainingGuide({ arrangement, videoUrl, imageUrls = [], feedback, feedbackRequest, onVideoRecorded }: {
  arrangement: ReactNode;
  videoUrl?: string | null;
  imageUrls?: string[];
  feedback?: ReactNode;
  feedbackRequest?: string;
  onVideoRecorded?: (file: File) => void;
}) {
  const { label: uiLabel } = useInterface();
  const guideId = useId();
  const stepButtons = useRef<Partial<Record<TrainingStage, HTMLButtonElement | null>>>({});
  const [stage, setStage] = useState<TrainingStage>('arrangement');
  useEffect(() => {
    if (feedbackRequest) setStage('feedback');
  }, [feedbackRequest]);
  const current = stage === 'feedback' && !feedback ? 'arrangement' : stage;
  const stages = feedback ? trainingStages : trainingStages.slice(0, 2);
  const selectStage = (next: TrainingStage) => {
    setStage(next);
    stepButtons.current[next]?.focus();
  };

  return <Stack spacing={1.5}>
    <Stack role="group" aria-label={uiLabel('跟练步骤')} direction="row" useFlexGap flexWrap="wrap"
      sx={{ bgcolor: 'var(--rehab-surface-container)', borderRadius: 'var(--radius-pill)', p: 0.5,
        '& button': { flex: '1 1 4.5em', minWidth: 0, px: 0.5, minHeight: 44, borderRadius: 'var(--radius-pill)' } }}>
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
          {uiLabel('开始同屏跟练')}
        </Button></Box>}
      </Stack>
    </Box>

    <Box id={`${guideId}-demonstration`} hidden={current !== 'demonstration'}>
      {current === 'demonstration' && <Stack spacing={1.5}>
        <FollowAlongStudio
          videoUrl={videoUrl}
          imageUrls={imageUrls}
          onRecorded={onVideoRecorded ? file => {
            onVideoRecorded(file);
            if (feedback) selectStage('feedback');
          } : undefined}
        />
        {feedback && <Box><Button variant="outlined" size="medium"
          sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
          onClick={() => selectStage('feedback')}>{uiLabel('直接记录本次执行')}</Button></Box>}
      </Stack>}
    </Box>

    {feedback && <Box id={`${guideId}-feedback`} hidden={current !== 'feedback'}>{feedback}</Box>}
  </Stack>;
}
