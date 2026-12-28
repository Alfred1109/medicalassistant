import { Link } from 'react-router-dom';
import { patientFile } from './patientFile';
import { Alert, Button, Chip, Paper, Stack, Typography } from '@mui/material';
import { useSelector } from 'react-redux';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { entitlementLabels, servicePackageError, servicePackages, servicePackageStatus } from '../../services/servicePackages';
import type { RootState } from '../../store';
import { formatAppDate } from '../../utils/dateTime';

async function readPackages(signal: AbortSignal) {
  const { data } = await servicePackages.mine(signal);
  return data;
}

function MyServicePackages() {
  const packages = useAsyncResource(readPackages);
  return <Stack spacing={2}>
    <Stack direction="row" justifyContent="space-between" alignItems="center">
      <Typography component="h1" variant="h5">我的机构服务包</Typography>
      <Button size="small" disabled={packages.loading} onClick={packages.reload}>刷新</Button>
    </Stack>
    <Button component={Link} to={patientFile('scope')} variant="outlined" sx={{alignSelf:'flex-start',minHeight:44}}>查看项目与授权</Button>
    {packages.loading && <Typography role="status">正在读取机构分配的服务包…</Typography>}
    {!!packages.error && <Alert severity="error" action={<Button onClick={packages.reload}>重试</Button>}>
      {servicePackageError(packages.error, '无法读取服务包。')}
    </Alert>}
    {packages.data && <>
      <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" alignItems="center">
        <Typography>当前可用权益</Typography>
        {packages.data.usable_entitlements.length === 0 ? <Typography color="text.secondary">暂无</Typography> :
          packages.data.usable_entitlements.map(code => <Chip key={code} color="success" label={entitlementLabels[code]} />)}
      </Stack>
      {packages.data.items.length === 0 && <Typography color="text.secondary">机构还没有为你分配服务包。</Typography>}
      {packages.data.items.map(row => <Paper key={row.id} variant="outlined" sx={{ p: 2 }}>
        <Stack spacing={1}>
          <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" alignItems="center">
            <Typography component="h2" variant="h6" sx={{ overflowWrap: 'anywhere' }}>{row.name}</Typography>
            <Chip size="small" label={servicePackageStatus[row.status]} color={row.usable ? 'success' : 'default'} />
          </Stack>
          <Typography variant="body2" color="text.secondary">{row.organization_name}</Typography>
          {row.description && <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{row.description}</Typography>}
          <Typography variant="body2">有效期 {formatAppDate(row.starts_at, 'minute')} 至 {formatAppDate(row.ends_at, 'minute')}</Typography>
          {row.usable && <Typography variant="body2">{row.entitlements.map(code => entitlementLabels[code]).join('、')}</Typography>}
        </Stack>
      </Paper>)}
    </>}
  </Stack>;
}

export default function PatientServicePackages() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor?.role === 'patient' ? <MyServicePackages key={actor.id} /> : null;
}
