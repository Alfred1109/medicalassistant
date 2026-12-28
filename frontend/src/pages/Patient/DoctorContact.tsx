import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { Container, Stack } from '@mui/material';
import PatientDoctorHandoff from '../../components/Communication/PatientDoctorHandoff';
import { useInterface } from '../../interface/InterfaceProvider';

export default function DoctorContact() {
  const { text } = useInterface();
  return (
    <Container maxWidth="md">
      <Stack spacing={2}>
        <WorkspaceHeading mb={0} title={text('联系医护', 'Contact your care team')} />
        <PatientDoctorHandoff />
      </Stack>
    </Container>
  );
}
