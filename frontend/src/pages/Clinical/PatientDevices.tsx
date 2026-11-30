import PatientSelect from '../../components/common/PatientSelect';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { apiService } from '../../services/api';
import { patientDomainErrorCopy } from '../../services/patientErrors';
import {
  mergePatientBatches,
  patientBatchComplete,
  patientLoadMoreAvailable,
  PATIENT_LIST_ONE_SHOT_CAP,
  PATIENT_LIST_PAGE_SIZE,
} from '../../services/patientList';
import DeviceBinding from '../Patient/DeviceBinding';
import { useInterface } from '../../interface/InterfaceProvider';
import { useScopedPatientOption } from '../../hooks/usePatientOptions';

type PatientChoice = { id: string; name: string };

const PatientDevices: React.FC = () => {
  const { text } = useInterface();
  const actor = useSelector((state: RootState) => state.auth.user);
  const [searchParams, setSearchParams] = useSearchParams();
  const [patients, setPatients] = useState<PatientChoice[]>([]);
  // T59 分页预适配：缺省仍为一次性全量拉取；「加载更多」为可选追加路径，
  // 仅在一次性结果达到上限阈值（canonical 域缺省截断场景）时出现。
  const [morePatients, setMorePatients] = useState<PatientChoice[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState('');
  const [allLoaded, setAllLoaded] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [managing, setManaging] = useState(false);
  const generation = useRef(0);
  const medical = actor?.role === 'doctor' || actor?.role === 'health_manager';
  const scopedPatientId = searchParams.get('patientId') || '';

  useEffect(() => {
    const request = ++generation.current;
    setPatients([]); setMorePatients([]); setMoreError(''); setAllLoaded(false);
    setManaging(false); setError('');
    if (!medical) return;
    setLoading(true);
    const fetch = actor.role === 'doctor' ? apiService.doctor.getPatients : apiService.healthManager.getPatients;
    fetch().then(({ data }) => {
      if (generation.current !== request) return;
      if (!Array.isArray(data) || data.some(patient => !patient || typeof patient.id !== 'string' || !patient.id)
          || new Set(data.map(patient => patient.id)).size !== data.length) {
        throw new Error('患者名单无效');
      }
      setPatients(data.map(patient => ({ id: patient.id, name: patient.name || '未命名患者' })));
    }).catch(error => {
      if (generation.current === request) setError(patientDomainErrorCopy(error) ?? '授权患者名单没有加载成功，请重试。');
    }).finally(() => {
      if (generation.current === request) setLoading(false);
    });
    return () => { generation.current += 1; };
  }, [actor?.id, actor?.role, medical, retry]);

  // 一次性全量 + 「加载更多」追加的合并视图；未追加时与原全量行为一致。
  const choices = useMemo(
    () => mergePatientBatches<PatientChoice>(patients, morePatients),
    [patients, morePatients]);
  const scopedChoice = choices.find(patient => patient.id === scopedPatientId);
  const scoped = useScopedPatientOption(actor?.role, actor?.id, !loading && !scopedChoice ? scopedPatientId : '');

  useEffect(() => {
    const requestedPatient = searchParams.get('patientId') || '';
    setSelectedId(choices.some(patient => patient.id === requestedPatient) ? requestedPatient : '');
  }, [choices, searchParams]);

  const handlePatientChange = (id: string) => {
    setSelectedId(id);
    const next = new URLSearchParams(searchParams);
    if (id) next.set('patientId', id);
    else next.delete('patientId');
    setSearchParams(next, { replace: true });
  };

  const handleLoadMore = async () => {
    if (loadingMore || loading || managing) return;
    const request = generation.current;
    setLoadingMore(true);
    setMoreError('');
    try {
      const { data } = await apiService.doctor.getPatients(
        { skip: choices.length, limit: PATIENT_LIST_PAGE_SIZE });
      const batch = Array.isArray(data) ? data : [];
      if (generation.current !== request) return;
      const fresh = batch
        .filter(patient => patient && typeof patient.id === 'string' && patient.id)
        .map(patient => ({ id: patient.id, name: patient.name || '未命名患者' }));
      setMorePatients(prev => mergePatientBatches<PatientChoice>(prev, fresh));
      if (patientBatchComplete(batch.length)) setAllLoaded(true);
    } catch (err) {
      // 患者域错误（含 503 INVALID_PATIENT_PAGINATION）走统一文案映射
      if (generation.current === request) setMoreError(patientDomainErrorCopy(err) ?? '加载更多患者失败，请重试。');
    } finally {
      if (generation.current === request) setLoadingMore(false);
    }
  };

  if (!medical) return <Alert severity="warning">{text('请从医护工作站进入患者设备管理。', 'Open patient device management from a clinical workspace.')}</Alert>;
  const selected = scopedPatientId ? scopedChoice ?? scoped.data : choices.find(patient => patient.id === selectedId);
  const scopedSelection = Boolean(selected && selected.id === scopedPatientId);
  const workspacePath = actor?.role === 'health_manager' ? '/app/health-manager' : '/app/doctor';
  // 分页追加仅面向医生端点：/health-managers/patients 尚未提供分页参数
  // （本任务范围仅覆盖 doctor find_assigned_patients 路径）。
  const doctorPaged = actor?.role === 'doctor';
  const showLoadMore = doctorPaged && patientLoadMoreAvailable(choices.length, allLoaded);
  return <Box>
    <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ sm: 'center' }} gap={1} sx={{ mb: 2 }}>
      <Typography variant="h5">{text('患者设备管理', 'Patient devices')}</Typography>
      {scopedSelection && <Button component={Link} size="small"
        to={`${workspacePath}/clinical?patientId=${encodeURIComponent(selected!.id)}`}>
        {text('返回患者工作区', 'Return to patient workspace')}
      </Button>}
    </Stack>
    <Stack spacing={2} sx={{ mb: 3 }}>
      <Typography color="text.secondary">{text('请选择您负责的患者，查看或管理该患者的设备绑定。', 'Select an assigned patient to view or manage their linked devices.')}</Typography>
      {(loading || scoped.loading) && <CircularProgress size={24} />}
      {!!scoped.error && <Alert severity="error" action={<Button onClick={scoped.reload}>{text('重试', 'Retry')}</Button>}>
        {patientDomainErrorCopy(scoped.error) ?? text('无法读取所选患者，请核对患者范围。', 'The selected patient could not be loaded.')}
      </Alert>}
      {error && <Alert severity="error" action={<Button color="inherit" onClick={() => setRetry(value => value + 1)}>{text('重试', 'Retry')}</Button>}>{error}</Alert>}
      {!loading && !error && choices.length === 0 && <Alert severity="info">{text('当前没有已分配的患者。', 'No assigned patients are available.')}</Alert>}
      {scopedSelection
        ? <Typography color="text.secondary">{text('当前患者：', 'Current patient: ')}{selected!.name}</Typography>
        : choices.length > 0 && <PatientSelect label={text('患者', 'Patient')} value={selectedId} disabled={managing}
          onChange={handlePatientChange} patients={choices} emptyLabel={text('选择患者', 'Select a patient')} sx={{ maxWidth: 400 }} />}
      {moreError && <Alert severity="error" action={<Button color="inherit" onClick={handleLoadMore}>{text('重试', 'Retry')}</Button>}>{moreError}</Alert>}
      {showLoadMore && <Button variant="outlined" onClick={handleLoadMore}
        disabled={loadingMore || managing} sx={{ alignSelf: 'flex-start' }}>
        {loadingMore ? text('加载中...', 'Loading…') : text('加载更多患者', 'Load more patients')}
      </Button>}
      {!showLoadMore && allLoaded && choices.length >= PATIENT_LIST_ONE_SHOT_CAP
        && <Typography variant="body2" color="text.secondary">{text('已加载全部患者', 'All patients loaded')}</Typography>}
    </Stack>
    {selected ? <DeviceBinding key={`${actor.id}:${selected.id}`} patientId={selected.id}
      patientName={selected.name} onManagingChange={setManaging} /> :
      !loading && !error && choices.length > 0 && <Alert severity="info">{text('选择患者后显示该患者的设备。', 'Select a patient to view their devices.')}</Alert>}
  </Box>;
};

export default PatientDevices;
