import React from 'react';
import { Container, Stack, Typography } from '@mui/material';
import PatientDoctorHandoff from '../../components/Communication/PatientDoctorHandoff';
import { useInterface } from '../../interface/InterfaceProvider';

export default function DoctorContact() {
  const { text } = useInterface();
  return (
    <Container maxWidth="md">
      <Stack spacing={2}>
        <Typography variant="h4" component="h1">{text('转人工联系医生', 'Contact a doctor')}</Typography>
        <Typography color="text.secondary">
          {text('选择与你有现存诊疗关系的医生进入医患消息。打开会话后，你可以手动填写并发送消息。', 'Choose a doctor with an existing care relationship to open a conversation. You can then write and send a message.')}
        </Typography>
        <PatientDoctorHandoff />
      </Stack>
    </Container>
  );
}
