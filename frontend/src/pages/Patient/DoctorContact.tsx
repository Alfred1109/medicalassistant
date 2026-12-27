import { Container, Stack, Typography } from '@mui/material';
import PatientDoctorHandoff from '../../components/Communication/PatientDoctorHandoff';
import { useInterface } from '../../interface/InterfaceProvider';

export default function DoctorContact() {
  const { text } = useInterface();
  return (
    <Container maxWidth="md">
      <Stack spacing={2}>
        <Typography variant="h4" component="h1">{text('联系医护', 'Contact your care team')}</Typography>
        <PatientDoctorHandoff />
      </Stack>
    </Container>
  );
}
