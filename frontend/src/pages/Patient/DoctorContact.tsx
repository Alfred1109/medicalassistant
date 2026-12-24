import { Container, Stack, Typography } from '@mui/material';
import PatientDoctorHandoff from '../../components/Communication/PatientDoctorHandoff';
import { useInterface } from '../../interface/InterfaceProvider';

export default function DoctorContact() {
  const { text } = useInterface();
  return (
    <Container maxWidth="md">
      <Stack spacing={2}>
        <Typography variant="h4" component="h1">{text('转人工联系医生', 'Contact a doctor')}</Typography>
        <PatientDoctorHandoff />
      </Stack>
    </Container>
  );
}
