import React from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import MenuBookIcon from '@mui/icons-material/MenuBook';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { patientClinical } from '../../services/patientClinical';
import type { PatientEducationCourse, PatientEducationMaterial } from '../../services/patientClinical';
import { CourseCards } from '../Clinical/EducationCoursePanel';
import { useInterface } from '../../interface/InterfaceProvider';

// 宣教材料阅读状态只有后端两种取值（assigned / read）；未知取值如实回显原文。
export function educationStatusLabel(status: string | undefined, text: (zh: string, en: string) => string = zh => zh): string {
  return status === 'read' ? text('已读', 'Read') : status === 'assigned' ? text('未读', 'Unread') : (status || text('未读', 'Unread'));
}

// 后端 FEEDBACK_TOO_LONG 上限 1000（clinical/workspace.py acknowledge_material）。
export function validEducationFeedback(feedback: string): boolean {
  return feedback.trim().length <= 1000;
}

const Education: React.FC = () => {
  const { text } = useInterface();
  const user = useSelector((state: RootState) => state.auth.user);
  const [materials, setMaterials] = React.useState<PatientEducationMaterial[]>([]);
  const [courses, setCourses] = React.useState<PatientEducationCourse[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [openId, setOpenId] = React.useState<string | null>(null);
  const [feedback, setFeedback] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [submitError, setSubmitError] = React.useState<string | null>(null);

  const load = React.useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const { data } = await patientClinical.education(signal);
      setMaterials(Array.isArray(data?.materials) ? data.materials : []);
      setCourses(Array.isArray(data?.courses) ? data.courses : []);
    } catch (err: any) {
      if (!signal?.aborted) {
        setMaterials([]);
        setCourses([]);
        setError(err?.response?.data?.detail?.message || err?.response?.data?.detail || err?.message || text('宣教材料加载失败', 'Could not load educational materials.'));
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (!user?.id) return;
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [user?.id, load]);

  const submitFeedback = async (material: PatientEducationMaterial) => {
    setSubmitError(null);
    if (!validEducationFeedback(feedback)) {
      setSubmitError(text('阅读反馈不能超过 1000 字。', 'Feedback must be 1,000 characters or fewer.'));
      return;
    }
    setSubmitting(true);
    try {
      await patientClinical.acknowledgeEducation(material.assignment_id, feedback.trim());
      setFeedback('');
      await load();
    } catch (err: any) {
      setSubmitError(err?.response?.data?.detail?.message || err?.response?.data?.detail || err?.message || text('阅读反馈提交失败', 'Could not submit feedback.'));
    } finally {
      setSubmitting(false);
    }
  };

  const unread = materials.filter(item => item.status !== 'read').length;

  return (
    <Paper sx={{ p: { xs: 2, md: 3 }, maxWidth: 850, mx: 'auto' }}>
      <Stack spacing={2}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <MenuBookIcon color="primary" />
          <Typography variant="h5" component="h1">{text('我的宣教课程', 'My education courses')}</Typography>
          {unread > 0 && <Chip label={text(`未读 ${unread}`, `${unread} unread`)} color="warning" size="small" />}
        </Box>
        <Typography variant="body2" color="text.secondary">
          {text('以下课程和材料由负责的医护人员分配。课程按课时学习，图片和视频在课时里打开。', 'Courses and materials below were assigned by your care team. Open each lesson for its text, pictures, and video.')}
        </Typography>
        {loading && <Box role="status"><CircularProgress size={24} aria-label={text('正在加载宣教材料', 'Loading educational materials')} /></Box>}
        {error && <Alert severity="error">{error}</Alert>}
        {!loading && !error && materials.length === 0 && courses.length === 0 && (
          <Alert severity="info">{text('目前没有分配给你的宣教课程。', 'No educational courses have been assigned to you.')}</Alert>
        )}
        <CourseCards courses={courses} patient onComplete={async (assignmentId, lessonId) => {
          await patientClinical.completeCourseLesson(assignmentId, lessonId);
          await load();
        }} />
        {materials.map(item => {
          const open = openId === item.assignment_id;
          return (
            <Box key={item.assignment_id} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2 }}>
              <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap' }}>
                <Chip size="small" color={item.status === 'read' ? 'success' : 'warning'}
                      label={educationStatusLabel(item.status, text)} />
                <Typography sx={{ flexGrow: 1, fontWeight: 500 }}>{item.title}</Typography>
                <Button size="small" onClick={() => { setOpenId(open ? null : item.assignment_id); setFeedback(''); setSubmitError(null); }}>
                  {open ? text('收起', 'Collapse') : text('查看材料', 'View material')}
                </Button>
              </Stack>
              {open && (
                <Stack spacing={1} sx={{ mt: 1 }}>
                  <Divider />
                  <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.body}</Typography>
                  {item.guidance && (
                    <Alert severity="info">
                      <Typography variant="body2">{text('医护指导：', 'Care team guidance: ')}{item.guidance}</Typography>
                    </Alert>
                  )}
                  {item.status === 'read' ? (
                    item.feedback && (
                      <Typography variant="body2" color="text.secondary">{text('我的阅读反馈：', 'My reading feedback: ')}{item.feedback}</Typography>
                    )
                  ) : (
                    <>
                      <TextField
                        label={text('阅读反馈（可选）', 'Reading feedback (optional)')}
                        multiline
                        minRows={2}
                        maxRows={4}
                        value={feedback}
                        onChange={event => { setFeedback(event.target.value); setSubmitError(null); }}
                        error={!validEducationFeedback(feedback)}
                        helperText={!validEducationFeedback(feedback) ? text('反馈不能超过 1000 字', 'Feedback must be 1,000 characters or fewer') : text('提交后材料标记为已读', 'Submitting marks this material as read')}
                        fullWidth
                      />
                      {submitError && <Alert severity="error">{submitError}</Alert>}
                      <Box>
                        <Button variant="contained" disabled={submitting || !validEducationFeedback(feedback)}
                                onClick={() => submitFeedback(item)}>
                          {submitting ? text('提交中…', 'Submitting…') : text('提交阅读反馈', 'Submit feedback')}
                        </Button>
                      </Box>
                    </>
                  )}
                </Stack>
              )}
            </Box>
          );
        })}
      </Stack>
    </Paper>
  );
};

export default Education;
