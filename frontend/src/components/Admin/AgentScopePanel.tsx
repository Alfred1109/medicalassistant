import { useEffect, useState } from 'react';
import {
  Alert, Box, Button, CircularProgress, FormControlLabel, Stack, Switch, Typography,
} from '@mui/material';
import httpClient from '../../services/httpClient';
import { useInterface } from '../../interface/InterfaceProvider';

type ScopeMap = {
  published_plans: boolean;
  approved_intake: boolean;
  approved_followups: boolean;
  daily_records: boolean;
  pose_analyses: boolean;
  confirmed_chart: boolean;
};

type ScopeResponse = {
  scope: ScopeMap;
  can_edit: boolean;
  updated_at?: string | null;
};

const SCOPE_ITEMS: { key: keyof ScopeMap; labelZh: string; labelEn: string }[] = [
  { key: 'published_plans', labelZh: '已发布康复方案与执行反馈', labelEn: 'Published plans & execution feedback' },
  { key: 'approved_intake', labelZh: '医生已确认的入组资料', labelEn: 'Doctor-confirmed intake' },
  { key: 'approved_followups', labelZh: '医生已审阅通过的随访', labelEn: 'Approved follow-up records' },
  { key: 'daily_records', labelZh: '患者日常康复记录', labelEn: 'Patient daily records' },
  { key: 'pose_analyses', labelZh: '已完成的姿态视频分析摘要', labelEn: 'Completed pose analysis summaries' },
  { key: 'confirmed_chart', labelZh: '医生已确认的病历摘要（默认关闭）', labelEn: 'Confirmed chart summary (off by default)' },
];

export default function AgentScopePanel() {
  const { text } = useInterface();
  const [scope, setScope] = useState<ScopeMap | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ severity: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    let active = true;
    httpClient.get<ScopeResponse>('/patient-assistant/conversation/data-scope')
      .then(({ data }) => {
        if (!active) return;
        setScope(data.scope);
        setCanEdit(Boolean(data.can_edit));
      })
      .catch(() => {
        if (active) setNotice({ severity: 'error', message: text('无法读取智能体数据范围配置', 'Could not load agent data scope') });
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [text]);

  const save = async () => {
    if (!scope || !canEdit) return;
    setSaving(true);
    setNotice(null);
    try {
      const { data } = await httpClient.put<ScopeResponse>('/patient-assistant/conversation/data-scope', scope);
      setScope(data.scope);
      setNotice({ severity: 'success', message: text('智能体数据范围已保存，立即生效。', 'Agent data scope saved.') });
    } catch {
      setNotice({ severity: 'error', message: text('保存失败，请确认管理员权限后重试。', 'Save failed. Admin role required.') });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <Box sx={{ py: 2 }}><CircularProgress size={20} /></Box>;
  }
  if (!scope) {
    return notice ? <Alert severity={notice.severity}>{notice.message}</Alert> : null;
  }

  return (
    <Box sx={{ mt: 3, p: 2.25, borderRadius: 'var(--radius-panel)', bgcolor: 'action.hover' }}>
      <Stack spacing={1.5}>
        <Typography variant="subtitle1" fontWeight={700}>
          {text('智能体可用数据范围', 'Assistant data scope')}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {canEdit
            ? text('仅管理员可调整总开关；入组、随访与病历须经医生确认后才会进入。', 'Admin controls allowlist; intake, follow-ups and chart require doctor review.')
            : text('当前为只读视图，仅平台管理员可修改。', 'Read-only view. Only admins may modify.')}
        </Typography>
        <Stack spacing={0.5}>
          {SCOPE_ITEMS.map(item => (
            <FormControlLabel
              key={item.key}
              control={
                <Switch
                  checked={scope[item.key]}
                  disabled={!canEdit || saving}
                  onChange={event => setScope(prev => prev ? { ...prev, [item.key]: event.target.checked } : prev)}
                />
              }
              label={<Typography variant="body2">{text(item.labelZh, item.labelEn)}</Typography>}
            />
          ))}
        </Stack>
        {notice && <Alert severity={notice.severity}>{notice.message}</Alert>}
        {canEdit && (
          <Box>
            <Button variant="contained" size="small" disabled={saving} onClick={() => void save()}>
              {saving ? text('保存中…', 'Saving…') : text('保存数据范围', 'Save data scope')}
            </Button>
          </Box>
        )}
      </Stack>
    </Box>
  );
}
