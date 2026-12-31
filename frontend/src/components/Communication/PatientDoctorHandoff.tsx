import { useInterface } from '../../interface/InterfaceProvider';
import React from 'react';
import {
  Alert,
  Avatar,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  List,
  ListItem,
  ListItemAvatar,
  ListItemText,
  Paper,
  Typography,
} from '@mui/material';
import { LocalHospital as DoctorIcon, SupportAgent as ManagerIcon } from '@mui/icons-material';
import { useNavigate } from 'react-router-dom';
import { chatApi, type CareContactDto } from '../../services/chatService';
import { apiErrorMessage } from '../../services/patientErrors';

/** A deliberate handoff into the existing, manually composed patient inbox. */
export default function PatientDoctorHandoff({ compact = false, followUpReturn, onConversation }: {
  onConversation?: (conversationId:string) => void;
  compact?: boolean; followUpReturn?: { path: string; returnTo?: unknown };
}) {
  const { text } = useInterface();
  const navigate = useNavigate();
  const [open, setOpen] = React.useState(false);
  const [contacts, setContacts] = React.useState<CareContactDto[]>([]);
  const [loadingContacts, setLoadingContacts] = React.useState(false);
  const [openingConversation, setOpeningConversation] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const loadContacts = async () => {
    setOpen(true);
    setLoadingContacts(true);
    setError(null);
    setContacts([]);
    try {
      setContacts(await chatApi.getCareContacts());
    } catch (loadError: any) {
      setError(apiErrorMessage(loadError, text('无法加载已授权联系人，请重试。', 'Could not load authorized contacts. Please try again.')));
    } finally {
      setLoadingContacts(false);
    }
  };

  const openConversation = async (contact: CareContactDto) => {
    setOpeningConversation(true);
    setError(null);
    try {
      const conversation = await chatApi.createAuthorizedConversation(contact.id);
      if (!conversation?.id) throw new Error(text('服务端没有返回会话标识，请重试。', 'The conversation could not be opened. Please try again.'));
      onConversation?.(conversation.id);
      setOpen(false);
      navigate(`/app/patient/communications?conversation=${encodeURIComponent(conversation.id)}`,
        followUpReturn ? { state: { followUpReturn } } : undefined);
    } catch (openError: any) {
      setError(apiErrorMessage(openError, text('无法打开会话，请重试。', 'Could not open the conversation. Please try again.')));
    } finally {
      setOpeningConversation(false);
    }
  };

  const doctors = contacts.filter(contact => contact.role === 'doctor');
  const managers = contacts.filter(contact => contact.role === 'health_manager');
  const renderContacts = (items: CareContactDto[], isBackup = false) => (
    <List disablePadding>
      {items.map(contact => (
        <ListItem key={contact.id} disableGutters sx={{flexWrap:'wrap', columnGap:1}}>
          <ListItemAvatar><Avatar>{isBackup ? <ManagerIcon /> : <DoctorIcon />}</Avatar></ListItemAvatar>
          <ListItemText sx={{minWidth:0, overflowWrap:'anywhere'}} primary={contact.name} secondary={isBackup ? text('已授权康复治疗师', 'Authorized rehabilitation therapist') : text('已授权医生', 'Authorized doctor')} />
          <Button size="small" variant={isBackup ? 'outlined' : 'contained'} disabled={openingConversation}
            aria-label={text('打开会话 · ', 'Open conversation with ') + contact.name}
            onClick={() => openConversation(contact)}>
            {openingConversation ? text('打开中…', 'Opening…') : text('打开会话', 'Open conversation')}
          </Button>
        </ListItem>
      ))}
    </List>
  );

  return (
    <>
      {compact ? <Button variant="outlined" startIcon={<ManagerIcon />} onClick={loadContacts}>
        {text('联系医护', 'Contact care team')}
      </Button> : <Paper variant="outlined" sx={{ p: 2 }}>
        <Box sx={{ display: 'flex', alignItems: { xs: 'stretch', sm: 'center' }, justifyContent: 'space-between', gap: 2, flexDirection: { xs: 'column', sm: 'row' } }}>
          <Typography color="text.secondary">{text('选择已授权的医护后，再编辑消息。', 'Choose an authorized care team member, then write your message.')}</Typography>
          <Button variant="contained" color="primary" startIcon={<ManagerIcon />} onClick={loadContacts}>
            {text('选择联系人', 'Choose a contact')}
          </Button>
        </Box>
      </Paper>}

      <Dialog open={open} onClose={() => !openingConversation && setOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>{text('选择已授权的联系人', 'Choose an authorized contact')}</DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2" color="text.secondary" sx={{mb:1}}>{text('选择后将打开会话，消息需由你自行编辑和发送。', 'Choosing a contact opens a conversation. You can write and send your own message.')}</Typography>
          {error && <Alert severity="error" sx={{ mb: 2 }} action={<Button color="inherit" size="small" onClick={loadContacts}>{text('重试', 'Retry')}</Button>}>{error}</Alert>}
          {loadingContacts ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 3 }}><CircularProgress size={26} /></Box>
          ) : (
            <>
              {doctors.length > 0 && renderContacts(doctors)}
              {managers.length > 0 && <>
                {doctors.length > 0 && <Divider sx={{ my: 1 }} />}
                <Typography variant="subtitle2" color="text.secondary" sx={{ pt: doctors.length ? 0 : 1 }}>
                  {text('康复治疗师（备选联系人）', 'Rehabilitation therapists (additional contacts)')}
                </Typography>
                {renderContacts(managers, true)}
              </>}
              {doctors.length === 0 && managers.length === 0 && !error && (
                <Typography color="text.secondary" sx={{ py: 2 }}>{text('当前没有可联系的已授权医生或康复治疗师。', 'There are no authorized doctors or rehabilitation therapists available to contact.')}</Typography>
              )}
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)} disabled={openingConversation}>{text('关闭', 'Close')}</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
