import { useCallback, useEffect, useState } from 'react';
import { Alert, Box, Button, Chip, LinearProgress, Stack, TextField, Typography } from '@mui/material';
import { useSelector } from 'react-redux';
import httpClient from '../../services/httpClient';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import type { RootState } from '../../store';

export interface CourseMedia {
  id: string;
  kind: 'image' | 'video' | string;
  content_type: string;
  filename: string;
  size: number;
}

export interface CourseLesson {
  id: string;
  title: string;
  body: string;
  done?: boolean;
  media: CourseMedia[];
}

export interface EducationCourse {
  id: string;
  title: string;
  summary: string;
  lessons: CourseLesson[];
  author_id?: string;
  assignment_id?: string | null;
  status?: string | null;
  completed_count?: number;
  lesson_count?: number;
}

interface EducationMaterial {
  id: string;
  title: string;
  body: string;
  author_id?: string;
  assignment_id?: string;
  status?: string;
  feedback?: string;
  guidance?: string;
}

interface EducationCatalog {
  courses: EducationCourse[];
  materials: EducationMaterial[];
}

const EMPTY_CATALOG: EducationCatalog = { courses: [], materials: [] };

interface DraftLesson {
  key: string;
  title: string;
  body: string;
  images: File[];
  video: File | null;
}

const statusLabel: Record<string, string> = {
  assigned: '未开始',
  in_progress: '学习中',
  completed: '已学完',
};

function courseProgress(course: EducationCourse) {
  return { done: course.completed_count ?? course.lessons.filter(lesson => lesson.done).length,
    total: course.lesson_count ?? course.lessons.length };
}

async function readCatalog(signal: AbortSignal, patientId?: string): Promise<EducationCatalog> {
  const { data } = await httpClient.get<EducationCatalog>('/clinical/education', {
    signal, params: patientId ? { patient_id: patientId } : undefined,
  });
  if (!Array.isArray(data?.courses) || !Array.isArray(data?.materials)) throw new Error('Invalid education response');
  return data;
}

async function sendMedia(courseId: string, lessonId: string, file: File) {
  const body = new FormData();
  body.set('file', file);
  return httpClient.post(`/clinical/education/courses/${courseId}/lessons/${lessonId}/media`, body, {
    timeout: 120000,
    transformRequest: [(data, headers) => { headers.delete('Content-Type'); return data; }],
  });
}

function LessonMedia({ item }: { item: CourseMedia }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let objectUrl = '';
    let cancelled = false;
    httpClient.get(`/clinical/education/media/${item.id}`, { responseType: 'blob', timeout: 120000 })
      .then(({ data }) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(data);
        setUrl(objectUrl);
      })
      .catch(() => { if (!cancelled) setUrl(''); });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [item.id]);
  if (!url) return <Typography variant="body2" color="text.secondary">{item.filename}</Typography>;
  if (item.kind === 'video') return <video src={url} controls style={{ width: '100%', maxHeight: 360 }} />;
  return <img src={url} alt={item.filename} style={{ maxWidth: '100%', borderRadius: 12 }} />;
}

export function CourseCards({ courses, patient, onComplete }: {
  courses: EducationCourse[];
  patient?: boolean;
  onComplete?: (assignmentId: string, lessonId: string) => Promise<void>;
}) {
  if (!courses.length) return null;
  return <Stack spacing={2}>
    {courses.map(course => {
      const { done, total } = courseProgress(course);
      return <Box key={course.assignment_id || course.id} sx={{ bgcolor: 'var(--rehab-surface-container)', borderRadius: 'var(--radius-panel)', p: 2 }}>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: 'wrap' }}>
          {course.status && <Chip size="small" color={course.status === 'completed' ? 'success' : 'warning'} label={statusLabel[course.status] || course.status} />}
          <Typography sx={{ fontWeight: 600 }}>{course.title}</Typography>
          <Typography variant="body2" color="text.secondary">{done}/{total} 节</Typography>
        </Stack>
        {course.summary && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{course.summary}</Typography>}
        {total > 0 && <LinearProgress variant="determinate" value={Math.round((done / total) * 100)} sx={{ mt: 1 }} />}
        <Stack spacing={1.5} sx={{ mt: 1.5 }}>
          {course.lessons.map((lesson, index) => <Box key={lesson.id}>
            <Typography fontWeight={600}>{index + 1}. {lesson.title}</Typography>
            {!patient && course.assignment_id && <Typography variant="body2" color={lesson.done ? 'success.main' : 'text.secondary'}>
              {lesson.done ? '本节已完成' : '本节待完成'}
            </Typography>}
            {lesson.body && <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{lesson.body}</Typography>}
            <Stack spacing={1} sx={{ mt: 1 }}>
              {lesson.media.map(item => <LessonMedia key={item.id} item={item} />)}
            </Stack>
            {patient && course.assignment_id && !lesson.done && (
              <Button variant="contained" size="small" sx={{ mt: 1 }} onClick={() => onComplete?.(course.assignment_id || '', lesson.id)}>完成本节</Button>
            )}
          </Box>)}
        </Stack>
      </Box>;
    })}
  </Stack>;
}

export default function EducationCoursePanel({ patientId, onMaterialsChange }: {
  patientId: string;
  onMaterialsChange?: (materials: EducationMaterial[]) => void;
}) {
  const actorId = useSelector((state: RootState) => state.auth.user?.id);
  const loadAssignments = useCallback((signal: AbortSignal) => readCatalog(signal, patientId), [patientId]);
  const library = useAsyncResource(readCatalog);
  const assignments = useAsyncResource(loadAssignments, Boolean(patientId));
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState('');
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [lessons, setLessons] = useState<DraftLesson[]>([{ key: '1', title: '', body: '', images: [], video: null }]);
  const [message, setMessage] = useState<{ target: 'finder' | 'editor'; severity: 'success' | 'warning'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [assigning, setAssigning] = useState(false);

  useEffect(() => {
    if (assignments.data) onMaterialsChange?.(assignments.data.materials);
  }, [assignments.data, onMaterialsChange]);

  const updateLesson = (key: string, patch: Partial<DraftLesson>) => {
    setLessons(current => current.map(lesson => lesson.key === key ? { ...lesson, ...patch } : lesson));
  };

  const save = async (assign: boolean) => {
    setMessage(null);
    if (!title.trim() || lessons.some(lesson => !lesson.title.trim())) {
      setMessage({ target: 'editor', severity: 'warning', text: '请填写课程标题和每一节的标题。' });
      return;
    }
    if (assign && !patientId) {
      setMessage({ target: 'editor', severity: 'warning', text: '请先选择患者，再分配课程。' });
      return;
    }
    setSaving(true);
    let created = false;
    try {
      const { data } = await httpClient.post('/clinical/education/courses', {
        title: title.trim(),
        summary: summary.trim(),
        lessons: lessons.map(lesson => ({ title: lesson.title.trim(), body: lesson.body.trim() })),
      });
      created = true;
      for (let index = 0; index < lessons.length; index += 1) {
        const lessonId = data.lessons[index].id;
        for (const file of lessons[index].images) await sendMedia(data.id, lessonId, file);
        if (lessons[index].video) await sendMedia(data.id, lessonId, lessons[index].video as File);
      }
      if (assign) await httpClient.post('/clinical/education/courses/assignments', { course_id: data.id, patient_id: patientId });
      setTitle('');
      setSummary('');
      setLessons([{ key: String(Date.now()), title: '', body: '', images: [], video: null }]);
      setMessage({ target: 'editor', severity: 'success', text: assign ? '课程已保存并分配给当前患者。' : '课程已保存。' });
    } catch (err) {
      const code = (err as { response?: { data?: { detail?: { code?: string } } } }).response?.data?.detail?.code;
      const message = code === 'UNSUPPORTED_FILE' ? '只接受 JPEG、PNG、WebP 图片，以及 MP4、WebM 视频。'
        : code === 'INVALID_FILE_SIZE' ? '图片不能超过 4MB，视频不能超过 12MB。'
          : created ? '剩余操作未确认，请在资料库及分配记录核对。' : '课程保存未确认，请核对资料库后再试。';
      setMessage({ target: 'editor', severity: 'warning', text: created ? `课程已创建。${message}` : message });
    } finally {
      library.reload();
      if (assign) assignments.reload();
      setSaving(false);
    }
  };

  const assign = async (kind: 'course' | 'material', id: string) => {
    setMessage(null);
    setAssigning(true);
    try {
      const course = kind === 'course';
      await httpClient.post(course ? '/clinical/education/courses/assignments' : '/clinical/education/assignments', {
        [course ? 'course_id' : 'material_id']: id, patient_id: patientId,
      });
      setMessage({ target: 'finder', severity: 'success', text: course ? '课程已分配给当前患者。' : '材料已分配给当前患者。' });
    } catch {
      setMessage({ target: 'finder', severity: 'warning', text: '分配未确认，请核对当前患者的记录后再试。' });
    } finally {
      assignments.reload();
      setAssigning(false);
    }
  };

  const assigned = assignments.data ?? EMPTY_CATALOG;
  const assignedCourses = new Map(assigned.courses.map(row => [row.id, row]));
  const assignedMaterials = new Map(assigned.materials.map(row => [row.id, row]));
  const catalog = library.data ?? EMPTY_CATALOG;
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = (fields: string[]) => {
    if (!terms.length) return true;
    const searchable = fields.join(' ').toLocaleLowerCase();
    return terms.every(term => searchable.includes(term));
  };
  const courses = catalog.courses.filter(course => matches([course.title, course.summary,
    ...course.lessons.flatMap(lesson => [lesson.title, lesson.body])]));
  const materials = catalog.materials.filter(material => matches([material.title, material.body]));
  const results = [
    ...courses.map(entry => ({ kind: 'course' as const, entry, receipt: assignedCourses.get(entry.id) })),
    ...materials.map(entry => ({ kind: 'material' as const, entry, receipt: assignedMaterials.get(entry.id) })),
  ];
  const busy = saving || assigning;
  const canAssign = Boolean(patientId && !assignments.loading && !busy);
  const authorLabel = (authorId?: string) => {
    if (!authorId) return '作者未记录';
    return authorId === actorId ? '本人创建' : '其他账号创建';
  };

  const catalogView = (
    <Box component="section" aria-label="宣教资料库">
      <Stack spacing={1.5}>
        <Typography component="h2" variant="h6">宣教资料库</Typography>
        <TextField size="small" label="搜索宣教资料" placeholder="标题、简介、课时或正文" value={query}
          onChange={event => { setQuery(event.target.value); setPreview(''); }} />
        {library.loading && <Typography role="status" color="text.secondary">正在读取宣教资料…</Typography>}
        {!!library.error && <Alert severity="warning" action={<Button onClick={library.reload}>重试</Button>}>宣教资料暂时无法读取。</Alert>}
        {assignments.loading && <Typography role="status" color="text.secondary">正在核对当前患者的分配记录…</Typography>}
        {!!assignments.error && <Alert severity="warning" action={<Button onClick={assignments.reload}>重试</Button>}>当前患者的分配记录暂时无法核对。</Alert>}
        {message?.target === 'finder' && <Alert severity={message.severity}>{message.text}</Alert>}
        {library.data && <Typography variant="body2" color="text.secondary" role="status">
          {courses.length || materials.length ? `${courses.length} 门课程 · ${materials.length} 份材料`
            : terms.length ? '没有匹配的宣教资料。' : '当前资料库没有课程或材料。'}
        </Typography>}
        {results.map(({ kind, entry, receipt }) => {
          const key = `${kind}-${entry.id}`;
          const opened = preview === key;
          let status = '';
          if (receipt && kind === 'course') {
            const { done, total } = courseProgress(receipt);
            status = `${statusLabel[receipt.status || ''] || '待确认'} · ${done}/${total} 节`;
          } else if (receipt) {
            status = receipt.status === 'read' ? '患者已阅读' : receipt.status === 'assigned' ? '患者尚未阅读' : '阅读状态待确认';
          }
          return <Box key={key} sx={{ bgcolor: 'var(--rehab-surface-container)', borderRadius: 'var(--radius-control)', p: 1.5 }}>
            <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" alignItems="center">
              <Typography fontWeight={600}>{entry.title}</Typography>
              <Chip size="small" variant="outlined" label={kind === 'course' ? '课程' : '材料'} />
              <Typography variant="caption" color="text.secondary">{authorLabel(entry.author_id)}</Typography>
              {status && <Chip size="small" label={`已分配 · ${status}`} />}
            </Stack>
            {kind === 'course' && entry.summary && <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{entry.summary}</Typography>}
            <Button size="small" aria-expanded={opened} onClick={() => setPreview(opened ? '' : key)}>
              {opened ? '收起预览' : kind === 'course' ? '查看课时' : '查看正文'}
            </Button>
            {patientId && !receipt && <Button variant="contained" size="small" disabled={!canAssign} onClick={() => void assign(kind, entry.id)}>分配给当前患者</Button>}
            {opened && (kind === 'course' ? entry.lessons.map(lesson => <Box key={lesson.id} sx={{ my: 1, ml: 1 }}>
              <Typography variant="body2" fontWeight={600}>{lesson.title}</Typography>
              <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{lesson.body}</Typography>
            </Box>) : <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{entry.body}</Typography>)}
          </Box>;
        })}
      </Stack>
    </Box>
  );
  if (!patientId) return catalogView;

  return <Stack spacing={2}>
    {catalogView}
    {assigned.courses.length > 0 && <>
      <Typography component="h2" variant="h6">当前患者的课程回执</Typography>
      <CourseCards courses={assigned.courses} />
    </>}
    <Typography fontWeight={600}>新建课程</Typography>
    <Typography variant="body2" color="text.secondary">图片 ≤ 4 MB，视频 ≤ 12 MB</Typography>
    {message?.target === 'editor' && <Alert severity={message.severity}>{message.text}</Alert>}
    <TextField size="small" label="课程标题" value={title} onChange={event => setTitle(event.target.value)} />
    <TextField size="small" label="课程简介" value={summary} onChange={event => setSummary(event.target.value)} />
    {lessons.map((lesson, index) => <Box key={lesson.key} sx={{ bgcolor: 'var(--rehab-surface-container)', borderRadius: 'var(--radius-control)', p: 1.5 }}>
      <Typography variant="body2" sx={{ mb: 1 }}>第 {index + 1} 节</Typography>
      <Stack spacing={1}>
        <TextField size="small" label="课时标题" value={lesson.title} onChange={event => updateLesson(lesson.key, { title: event.target.value })} />
        <TextField size="small" label="正文" multiline minRows={2} value={lesson.body} onChange={event => updateLesson(lesson.key, { body: event.target.value })} />
        <Button size="small" component="label" sx={{ alignSelf: 'flex-start' }}>添加图片
          <input hidden type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={event => updateLesson(lesson.key, { images: [...lesson.images, ...Array.from(event.target.files || [])] })} />
        </Button>
        {lesson.images.length > 0 && <Typography variant="body2">{lesson.images.map(file => file.name).join('、')}</Typography>}
        <Button size="small" component="label" sx={{ alignSelf: 'flex-start' }}>添加视频
          <input hidden type="file" accept="video/mp4,video/webm" onChange={event => updateLesson(lesson.key, { video: event.target.files?.[0] || null })} />
        </Button>
        {lesson.video && <Typography variant="body2">{lesson.video.name}</Typography>}
      </Stack>
    </Box>)}
    <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
      <Button size="small" onClick={() => setLessons(current => [...current, { key: String(Date.now()), title: '', body: '', images: [], video: null }])}>添加课时</Button>
      <Button variant="outlined" disabled={busy} onClick={() => save(false)}>保存课程</Button>
      <Button variant="contained" disabled={!canAssign} onClick={() => save(true)}>保存并分配给当前患者</Button>
    </Stack>
  </Stack>;
}
