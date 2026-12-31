import { useSearchParams } from 'react-router-dom';
import { Box, Tab, Tabs, Typography } from '@mui/material';
import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useInterface } from '../../interface/InterfaceProvider';
import AccessApplications from './AccessApplications';
import AccountBindings from './AccountBindings';

type AccessTab = 'applications' | 'bindings';

function parseTab(value: string | null): AccessTab {
  return value === 'bindings' ? 'bindings' : 'applications';
}

export default function AccessAndBindings() {
  const { text } = useInterface();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = parseTab(searchParams.get('tab'));

  const setTab = (next: AccessTab) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'applications') params.delete('tab');
    else params.set('tab', next);
    setSearchParams(params, { replace: true });
  };

  return (
    <Box>
      <WorkspaceHeading mb={0.5} title={text('接入与绑定', 'Access & bindings')} />
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
        {text(
          '集中管理账号准入与档案绑定：审核统一登录（MedVault / OneID）的新接入申请，或手工维护患者登录账号与临床档案的绑定。',
          'Manage account onboarding and patient bindings: review SSO access requests or manually link patient accounts to clinical records.',
        )}
      </Typography>

      <Tabs
        value={tab}
        onChange={(_, next: AccessTab) => setTab(next)}
        sx={{ mb: 2, borderBottom: 1, borderColor: 'divider' }}
      >
        <Tab value="applications" label={text('接入申请', 'Access requests')} />
        <Tab value="bindings" label={text('账号绑定管理', 'Account bindings')} />
      </Tabs>

      {tab === 'applications' && <AccessApplications embedded />}
      {tab === 'bindings' && <AccountBindings embedded />}
    </Box>
  );
}
