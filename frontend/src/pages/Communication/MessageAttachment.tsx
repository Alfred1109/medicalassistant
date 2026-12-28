import React from 'react';
import { Box, Button, Typography } from '@mui/material';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import { useInterface } from '../../interface/InterfaceProvider';
import { chatApi, formatAttachmentSize, isImageAttachment, type AttachmentDto } from '../../services/chatService';

export default function MessageAttachment({ attachment }: { attachment: Partial<AttachmentDto> }) {
  const { text } = useInterface();
  const [preview, setPreview] = React.useState<string>();
  const [downloading, setDownloading] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const downloadRequest = React.useRef<AbortController>();
  const { id, kind, name, size, url, content_type: contentType } = attachment;

  React.useEffect(() => {
    setPreview(undefined);
    setFailed(false);
    setDownloading(false);
    if (!isImageAttachment({ kind, content_type: contentType })) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    chatApi.fetchAttachment({ id, url }, controller.signal).then(blob => {
      if (!controller.signal.aborted) {
        objectUrl = URL.createObjectURL(blob);
        setPreview(objectUrl);
      }
    }).catch(() => {});
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id, url, kind, contentType]);

  React.useEffect(() => () => downloadRequest.current?.abort(), [id, url]);

  const download = async () => {
    if (downloadRequest.current) return;
    const controller = new AbortController();
    downloadRequest.current = controller;
    setDownloading(true);
    setFailed(false);
    try {
      const blob = await chatApi.fetchAttachment({ id, url }, controller.signal);
      if (controller.signal.aborted) return;
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = name || text('附件', 'Attachment');
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (downloadRequest.current === controller) {
        downloadRequest.current = undefined;
        if (!controller.signal.aborted) setDownloading(false);
      }
    }
  };

  return (
    <Box>
      {preview && <Box component="img" src={preview} alt={name || text('图片附件', 'Image attachment')}
        sx={{ display: 'block', maxWidth: 220, maxHeight: 160, borderRadius: 'var(--radius-control)' }} />}
      <Button size="small" color="inherit" startIcon={<AttachFileIcon />} disabled={downloading}
        onClick={() => void download()}>
        {name || text('附件', 'Attachment')}{size ? ` (${formatAttachmentSize(size)})` : ''}
      </Button>
      {failed && <Typography role="alert" variant="caption" display="block">
        {text('附件下载失败，请重试。', 'Could not download the attachment. Retry.')}
      </Typography>}
    </Box>
  );
}
