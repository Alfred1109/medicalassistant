import { Button, Paper, Stack, Typography } from '@mui/material';
import { Link } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import ExerciseRecommendations from '../Recommendations/ExerciseRecommendations';
import { useInterface } from '../../interface/InterfaceProvider';

/** Adds a real patient-facing handoff link without changing the training page. */
export default function PatientAssistantRecommendations() {
  const { text } = useInterface();
  const role = useSelector((state: RootState) => state.auth.user?.role);
  if (role !== 'patient') return <ExerciseRecommendations />;
  return (
    <Stack spacing={2}>
      <Typography component="h2" variant="h5">{text('训练咨询', 'Training support')}</Typography>
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} alignItems={{ xs: 'stretch', sm: 'center' }} justifyContent="space-between">
          <Typography variant="body2" color="text.secondary">
            {text('训练推荐或助手建议需要医生进一步协助时，可以转人工联系已授权医生。', 'If you need help with an exercise recommendation or assistant suggestion, contact an authorized doctor.')}
          </Typography>
          <Button component={Link} to="/app/patient/assistant">{text('向康复助手提问', 'Ask the rehabilitation assistant')}</Button>
          <Button variant="contained" component={Link} to="/app/patient/contact-doctor">
            {text('转人工 / 联系医生', 'Contact a doctor')}
          </Button>
        </Stack>
      </Paper>
      <ExerciseRecommendations />
    </Stack>
  );
}
