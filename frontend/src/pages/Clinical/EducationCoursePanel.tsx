import React, { useEffect, useState } from 'react';
import { Alert, Box, Button, Chip, LinearProgress, Stack, TextField, Typography } from '@mui/material';
import httpClient from '../../services/httpClient';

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
  assignment_id?: string | null;
  status?: string | null;
  completed_count?: number;
  lesson_count?: number;
}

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
  return <img src={url} alt={item.filename} style={{ maxWidth: '100%', borderRadius: 8 }} />;
}

export function CourseCards({ courses, patient, onComplete }: {
  courses: EducationCourse[];
  patient?: boolean;
  onComplete?: (assignmentId: string, lessonId: string) => Promise<void>;
}) {
  if (!courses.length) return null;
  return <Stack spacing={2}>
    {courses.map(course => {
      const total = course.lesson_count ?? course.lessons.length;
      const done = course.completed_count ?? course.lessons.filter(lesson => lesson.done).length;
      return <Box key={course.assignment_id || course.id} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2 }}>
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
            {lesson.body && <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{lesson.body}</Typography>}
            <Stack spacing={1} sx={{ mt: 1 }}>
              {lesson.media.map(item => <LessonMedia key={item.id} item={item} />)}
            </Stack>
            {patient && course.assignment_id && !lesson.done && (
              <Button size="small" sx={{ mt: 1 }} onClick={() => onComplete?.(course.assignment_id || '', lesson.id)}>完成本节</Button>
            )}
          </Box>)}
        </Stack>
      </Box>;
    })}
  </Stack>;
}

export default function EducationCoursePanel({ patientId }: { patientId: string }) {
  const [library, setLibrary] = useState<EducationCourse[]>([]);
  const [assigned, setAssigned] = useState<EducationCourse[]>([]);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [lessons, setLessons] = useState<DraftLesson[]>([{ key: '1', title: '', body: '', images: [], video: null }]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const load = async (id: string) => {
    const [own, current] = await Promise.all([
      httpClient.get('/clinical/education'),
      id ? httpClient.get('/clinical/education', { params: { patient_id: id } }) : Promise.resolve({ data: { courses: [] } }),
    ]);
    setLibrary(own.data.courses || []);
    setAssigned(current.data.courses || []);
  };

  useEffect(() => { load(patientId).catch(() => setError('课程没有加载出来。')); }, [patientId]);

  const updateLesson = (key: string, patch: Partial<DraftLesson>) => {
    setLessons(current => current.map(lesson => lesson.key === key ? { ...lesson, ...patch } : lesson));
  };

  const save = async (assign: boolean) => {
    setError('');
    if (!title.trim() || lessons.some(lesson => !lesson.title.trim())) {
      setError('请填写课程标题和每一节的标题。');
      return;
    }
    if (assign && !patientId) {
      setError('请先选择患者，再分配课程。');
      return;
    }
    setSaving(true);
    try {
      const { data } = await httpClient.post('/clinical/education/courses', {
        title: title.trim(),
        summary: summary.trim(),
        lessons: lessons.map(lesson => ({ title: lesson.title.trim(), body: lesson.body.trim() })),
      });
      for (let index = 0; index < lessons.length; index += 1) {
        const lessonId = data.lessons[index].id;
        for (const file of lessons[index].images) await sendMedia(data.id, lessonId, file);
        if (lessons[index].video) await sendMedia(data.id, lessonId, lessons[index].video as File);
      }
      if (assign) await httpClient.post('/clinical/education/courses/assignments', { course_id: data.id, patient_id: patientId });
      setTitle('');
      setSummary('');
      setLessons([{ key: String(Date.now()), title: '', body: '', images: [], video: null }]);
      await load(patientId);
    } catch (err: any) {
      const code = err?.response?.data?.detail?.code;
      setError(code === 'UNSUPPORTED_FILE' ? '只接受 JPEG、PNG、WebP 图片，以及 MP4、WebM 视频。'
        : code === 'INVALID_FILE_SIZE' ? '图片不能超过 4MB，视频不能超过 12MB。'
          : '课程没有保存。');
    } finally {
      setSaving(false);
    }
  };

  return <Stack spacing={2}>
    <Typography fontWeight={600}>新建课程</Typography>
    <Typography variant="body2" color="text.secondary">一节课可以包含正文、图片和视频。图片不超过 4MB，视频不超过 12MB。</Typography>
    {error && <Alert severity="warning">{error}</Alert>}
    <TextField size="small" label="课程标题" value={title} onChange={event => setTitle(event.target.value)} />
    <TextField size="small" label="课程简介" value={summary} onChange={event => setSummary(event.target.value)} />
    {lessons.map((lesson, index) => <Box key={lesson.key} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.5 }}>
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
      <Button variant="outlined" disabled={saving} onClick={() => save(false)}>保存课程</Button>
      <Button variant="contained" disabled={saving} onClick={() => save(true)}>保存并分配给当前患者</Button>
    </Stack>
    {assigned.length > 0 && <>
      <Typography fontWeight={600}>已分配给当前患者</Typography>
      <CourseCards courses={assigned} />
    </>}
    {library.length > 0 && <>
      <Typography fontWeight={600}>我的课程</Typography>
      <Stack spacing={1}>
        {library.map(course => <Stack key={course.id} direction="row" spacing={1} alignItems="center">
          <Typography sx={{ flexGrow: 1 }}>{course.title}（{course.lesson_count ?? course.lessons.length} 节）</Typography>
          <Button size="small" disabled={!patientId || saving} onClick={async () => {
            try {
              await httpClient.post('/clinical/education/courses/assignments', { course_id: course.id, patient_id: patientId });
              await load(patientId);
            } catch {
              setError('课程没有分配给当前患者。');
            }
          }}>分配给当前患者</Button>
        </Stack>)}
      </Stack>
    </>}
  </Stack>;
}
