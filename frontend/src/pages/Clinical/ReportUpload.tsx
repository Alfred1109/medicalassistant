import { useRef, useState } from 'react';
import { Alert, Button, Stack, TextField } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';
import httpClient from '../../services/httpClient';
import { patientDomainErrorCopy } from '../../services/patientErrors';

type Props = {
  patientId: string;
  disabled?: boolean;
  onBusy?: (busy:boolean) => void;
  onUploaded: (report:{id:string; filename:string; report_date:string}) => void;
};

export default function ReportUpload({ patientId, onUploaded, disabled, onBusy }: Props) {
  const { text } = useInterface();
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{error:boolean; message:string}>();
  const input = useRef<HTMLInputElement>(null);
  const upload = async (file?:File) => {
    if (!file || busy || !date || disabled) return;
    setBusy(true);
    onBusy?.(true);
    setNotice(undefined);
    const body = new FormData();
    body.set('file',file);
    body.set('report_date',date);
    body.set('stated_patient_id', patientId);
    try {
      const { data } = await httpClient.post('/clinical/patients/'+encodeURIComponent(patientId)+'/reports', body,
        { transformRequest: [(form,headers) => { headers.delete('Content-Type'); return form; }] });
      if (data?.patient_id !== patientId || typeof data.id !== 'string' || !data.id) throw Error('Invalid report receipt');
      setNotice({error:false, message:text('报告已上传，等待医护审核。','Uploaded. Awaiting review.')});
      onUploaded({id:data.id, filename:data.filename || file.name, report_date:data.report_date || date});
    } catch (error) {
      setNotice({error:true, message:patientDomainErrorCopy(error) ?? text('未确认上传结果，请先核对报告列表再重试。','Check your report list before trying again.')});
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  };
  return <Stack spacing={1.25} sx={{ pt: 1 }}>
    <Stack direction={{xs:'column',sm:'row'}} gap={1.5} alignItems={{sm:'center'}}>
      <TextField size="small" type="date" required label={text('报告日期','Report date')} value={date}
        disabled={disabled || busy} InputLabelProps={{shrink:true}} onChange={event=>setDate(event.target.value)} />
      <input ref={input} hidden type="file" accept="application/pdf,image/jpeg,image/png" onChange={e=>{
        const file=e.target.files?.[0]; e.target.value=''; void upload(file);
      }} />
      <Button variant="outlined" sx={{minHeight:44}} disabled={!date || busy || disabled} onClick={()=>input.current?.click()}>
        {busy ? text('正在上传…','Uploading…') : text('上传报告','Upload report')}
      </Button>
    </Stack>
    {notice && <Alert severity={notice.error?'warning':'success'}>{notice.message}</Alert>}
  </Stack>;
}
