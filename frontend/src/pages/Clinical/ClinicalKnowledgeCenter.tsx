import { useCallback, useState } from 'react';
import { Alert, Box, Button, Chip, CircularProgress, Divider, Paper, Stack, Tab, Tabs, TextField, Typography } from '@mui/material';
import { Link } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useInterface } from '../../interface/InterfaceProvider';
import httpClient from '../../services/httpClient';
import type { RootState } from '../../store';
import type { EducationCourse } from './EducationCoursePanel';

interface Material { id: string; title: string; body: string }
interface Catalog { courses: EducationCourse[]; materials: Material[] }

async function readCatalog(signal: AbortSignal): Promise<Catalog> {
  const { data } = await httpClient.get<Catalog>('/clinical/education', { signal });
  if (!Array.isArray(data?.courses) || !Array.isArray(data?.materials)) {
    throw new Error('Invalid education catalog');
  }
  return data;
}

export default function ClinicalKnowledgeCenter() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor?.role === 'doctor' ? <KnowledgeForDoctor key={actor.id} /> : null;
}

function KnowledgeForDoctor() {
  const { text } = useInterface();
  const [tab, setTab] = useState<'education' | 'resources'>('education');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState('');
  const load = useCallback((signal: AbortSignal) => readCatalog(signal), []);
  const catalog = useAsyncResource(load);
  const term = query.trim().toLocaleLowerCase();
  const materials = (catalog.data?.materials ?? []).filter(item =>
    [item.title, item.body].some(value => value?.toLocaleLowerCase().includes(term)));
  const courses = (catalog.data?.courses ?? []).filter(item =>
    [item.title, item.summary, ...item.lessons.flatMap(lesson => [lesson.title, lesson.body])]
      .some(value => value?.toLocaleLowerCase().includes(term)));
  const hasResults = materials.length + courses.length > 0;

  return <Stack spacing={2.5} sx={{ maxWidth: 1000, mx: 'auto', width: '100%' }}>
    <Box component="header">
      <Typography variant="h4" component="h1" fontWeight={700}>{text('知识中心', 'Knowledge center')}</Typography>
      <Typography color="text.secondary" variant="body2" sx={{ mt: 0.75 }}>
        {text('查阅我的宣教内容和常用资料。', 'Review your education materials and resources.')}
      </Typography>
    </Box>
    <Paper variant="outlined" sx={{ borderRadius: 2, overflow: 'hidden' }}>
      <Tabs value={tab} onChange={(_, value) => setTab(value)} aria-label={text('知识中心分类', 'Knowledge categories')}>
        <Tab value="education" label={text('患者宣教', 'Patient education')} />
        <Tab value="resources" label={text('常用资料', 'Resources')} />
      </Tabs>
      <Divider />
      {tab === 'education' ? <Stack spacing={2} sx={{ p: { xs: 2, sm: 2.5 } }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ sm: 'center' }} gap={1.5} justifyContent="space-between">
          <Box>
            <Typography component="h2" variant="h6" fontWeight={700}>{text('我的宣教内容', 'My education content')}</Typography>
            <Typography variant="body2" color="text.secondary">{text('包含本人创建的课程和材料。', 'Courses and materials created by you.')}</Typography>
          </Box>
          <TextField size="small" type="search" label={text('搜索宣教内容', 'Search education')} value={query}
            onChange={event => setQuery(event.target.value)} sx={{ minWidth: { sm: 240 } }} />
        </Stack>
        {catalog.loading && <CircularProgress size={24} aria-label={text('正在读取宣教内容', 'Loading education content')} />}
        {Boolean(catalog.error) && <Alert severity="warning" action={<Button onClick={catalog.reload}>{text('重试', 'Retry')}</Button>}>
          {text('宣教内容读取失败。', 'Could not load education content.')}
        </Alert>}
        {catalog.data && !hasResults && <Typography color="text.secondary">
          {term ? text('没有找到匹配的内容。', 'No matching content.') : text('暂无宣教课程或材料。', 'No education courses or materials yet.')}
        </Typography>}
        {courses.map(course => {
          const key = 'course:' + course.id;
          const expanded = open === key;
          return <Paper key={key} variant="outlined" sx={{ p: 2, overflowWrap: 'anywhere' }}>
            <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
              <Typography component="h3" fontWeight={700}>{course.title}</Typography>
              <Chip size="small" label={text('课程', 'Course')} />
              <Typography variant="caption" color="text.secondary">{course.lessons.length} {text('节', 'lessons')}</Typography>
            </Stack>
            {course.summary && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{course.summary}</Typography>}
            <Button size="small" aria-expanded={expanded} onClick={() => setOpen(expanded ? '' : key)}>
              {expanded ? text('收起课时', 'Hide lessons') : text('查看课时', 'View lessons')}
            </Button>
            {expanded && <Stack spacing={1.5} sx={{ mt: 1 }}>
              {course.lessons.map(lesson => <Box key={lesson.id}>
                <Typography variant="subtitle2">{lesson.title}</Typography>
                <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{lesson.body}</Typography>
                {lesson.media?.length > 0 && <Typography variant="caption" color="text.secondary">
                  {text('附件可在患者工作区查看。', 'Attachments are available in the patient workspace.')}
                </Typography>}
              </Box>)}
            </Stack>}
          </Paper>;
        })}
        {materials.map(material => {
          const key = 'material:' + material.id;
          const expanded = open === key;
          return <Paper key={key} variant="outlined" sx={{ p: 2, overflowWrap: 'anywhere' }}>
            <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
              <Typography component="h3" fontWeight={700}>{material.title}</Typography>
              <Chip size="small" label={text('材料', 'Material')} />
            </Stack>
            <Button size="small" aria-expanded={expanded} onClick={() => setOpen(expanded ? '' : key)}>
              {expanded ? text('收起正文', 'Hide text') : text('查看正文', 'View text')}
            </Button>
            {expanded && <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{material.body}</Typography>}
          </Paper>;
        })}
        <Box><Button component={Link} to="/app/doctor/clinical?tab=education" variant="outlined">
          {text('选择患者并管理宣教', 'Manage patient education')}
        </Button></Box>
      </Stack> : <Stack spacing={1.5} sx={{ p: { xs: 2, sm: 2.5 } }}>
        {[
          { title: text('问卷与量表', 'Questionnaires'), detail: text('查看任务，选择患者后分配问卷。', 'Review tasks and assign questionnaires.'), to: '/app/doctor/form-fill' },
          { title: text('康复练习库', 'Exercise library'), detail: text('查看已有康复练习及指导内容。', 'Review rehabilitation exercises and guidance.'), to: '/app/exercises' },
        ].map(item => <Paper key={item.to} variant="outlined" sx={{ p: 2 }}>
          <Typography component="h2" fontWeight={700}>{item.title}</Typography>
          <Typography variant="body2" color="text.secondary">{item.detail}</Typography>
          <Button component={Link} to={item.to} size="small">{text('查看', 'Open')}</Button>
        </Paper>)}
      </Stack>}
    </Paper>
  </Stack>;
}
