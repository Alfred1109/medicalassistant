import { useRef, useState, type PointerEvent } from 'react';
import { Box, Button, Stack, Typography } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';

export interface ProjectFields {
  version?: string;
  project_name?: string;
  sync_status?: string;
  receipt_id?: string;
  status?: string;
}

export function validReceipt(row: ProjectFields) {
  return row.status === 'signed' && !!row.version && row.sync_status === 'synced' &&
    typeof row.receipt_id === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(row.receipt_id);
}

export function ProjectLabel({ row }: { row: ProjectFields }) {
  const { text } = useInterface();
  if (!row.version) return null;
  return <Box component="span" sx={{ display:'block', color:'text.secondary', fontSize:'0.9rem', overflowWrap:'anywhere' }}>
    {row.project_name} · {text('版本','Version')} {row.version}
    {validReceipt(row) ? ' · '+text('已同步','Synced')+' · '+row.receipt_id :
      row.sync_status ? ' · '+text('已保存，待同步','Saved, awaiting sync') : ''}
  </Box>;
}

export type Lines = [number, number][][];
export function SignaturePad({ disabled, onChange }: {disabled:boolean; onChange:(value:Lines | null)=>void}) {
  const { text } = useInterface();
  const canvas = useRef<HTMLCanvasElement>(null);
  const lines = useRef<Lines>([]);
  const active = useRef<number | null>(null);
  const count = useRef(0);
  const [full,setFull] = useState(false);
  const clear = () => {
    active.current = null;
    lines.current = [];
    count.current = 0;
    setFull(false);
    canvas.current?.getContext('2d')?.clearRect(0,0,1000,500);
    onChange(null);
  };
  const point = (e:PointerEvent<HTMLCanvasElement>) => {
    if (disabled || active.current !== e.pointerId) return;
    if (count.current >= 4096) { setFull(true); return; }
    const target = e.currentTarget;
    const ctx = target.getContext('2d');
    if (!ctx) return;
    const {left,top,width,height} = target.getBoundingClientRect();
    const x = Math.round(1000 * Math.max(0,Math.min(1,(e.clientX-left)/width)));
    const y = Math.round(500 * Math.max(0,Math.min(1,(e.clientY-top)/height)));
    const line = lines.current[lines.current.length-1];
    const last = line[line.length-1];
    if (last) {
      if (last[0]===x && last[1]===y) return;
      ctx.lineWidth = 7; ctx.lineCap = 'round'; ctx.strokeStyle = '#18243a';
      ctx.beginPath(); ctx.moveTo(...last); ctx.lineTo(x,y); ctx.stroke();
    }
    line.push([x,y]); count.current++;
  };
  return <Stack spacing={1} sx={{width:'100%',maxWidth:460}}>
    <Stack direction="row" alignItems="center" justifyContent="space-between">
      <Typography>{text('手写签名','Handwritten signature')}</Typography>
      <Button disabled={disabled} onClick={clear}>{text('清除重签','Clear and retry')}</Button>
    </Stack>
    <canvas ref={canvas} width={1000} height={500} aria-label={text('手写签名区域','Signature area')}
      style={{width:'100%',height:'auto',touchAction:'none',backgroundColor:'#fff',outline:'1px dashed #677384',borderRadius:4}}
      onPointerDown={e=>{
        if (disabled || e.button!==0 || active.current!==null) return;
        onChange(null);
        if (lines.current.length>=100) { setFull(true); return; }
        active.current=e.pointerId; e.currentTarget.setPointerCapture(e.pointerId);
        lines.current.push([]); point(e);
      }} onPointerMove={point}
      onLostPointerCapture={()=>{active.current=null;}}
      onPointerUp={e=>{
        if (active.current!==e.pointerId) return;
        point(e); active.current=null;
        const ink = lines.current.filter(line=>line.length>1);
        if (!full && ink.some(line=>[0,1].some(axis=>{
          const values=line.map(p=>p[axis]);
          return Math.max(...values)-Math.min(...values)>=20;
        }))) onChange(ink);
      }} />
    {full && <Typography role="alert">{text('已达到笔画上限，请清除重签。','Stroke limit reached. Clear and try again.')}</Typography>}
    <Typography variant="body2" color="text.secondary">
      {text('请阅读全文，用手指或鼠标签名。提交后，姓名和笔迹将与文件一起保存，项目开通回传后同步至 MedVault。退出将清除未提交的笔迹。','Read the document and sign by touch or mouse. Your name and handwriting will be saved with the document and sent to MedVault when enabled. Leaving discards unsaved strokes.')}
    </Typography>
  </Stack>;
}
