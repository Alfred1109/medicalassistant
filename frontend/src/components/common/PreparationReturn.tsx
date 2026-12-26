import { Button } from '@mui/material';
import { Link, useLocation } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { useInterface } from '../../interface/InterfaceProvider';
import type { RootState } from '../../store';
import { taskReturn } from '../../utils/clinicalTasks';

/** Only a validated preparation origin can add a shortcut to the regular patient navigation. */
export default function PreparationReturn({ patientId }: { patientId: string }) {
  const actor = useSelector((state: RootState) => state.auth.user);
  const origin = useLocation().state?.taskOrigin;
  const { text } = useInterface();
  const back = actor && origin?.queue === 'preparation' && taskReturn(actor, patientId, null, origin);
  return back ? <Button component={Link} to={back.to} state={back.state} sx={{minHeight:44}}>
    {back.home ? text('返回工作台','Back to dashboard') : text('返回准备事项','Back to preparation')}
  </Button> : null;
}
