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
export default function PatientDoctorHandoff({ compact = false }: { compact?: boolean }) {
  const { label: uiLabel } = useInterface();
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
      setError(apiErrorMessage(loadError, '无法加载已授权联系人，请重试。'));
    } finally {
      setLoadingContacts(false);
    }
  };

  const openConversation = async (contact: CareContactDto) => {
    setOpeningConversation(true);
    setError(null);
    try {
      const conversation = await chatApi.createAuthorizedConversation(contact.id);
      if (!conversation?.id) throw new Error('服务端没有返回会话标识，请重试。');
      setOpen(false);
      navigate(`/app/patient/communications?conversation=${encodeURIComponent(conversation.id)}`);
    } catch (openError: any) {
      setError(apiErrorMessage(openError, '无法打开会话，请重试。'));
    } finally {
      setOpeningConversation(false);
    }
  };

  const doctors = contacts.filter(contact => contact.role === 'doctor');
  const managers = contacts.filter(contact => contact.role === 'health_manager');
  const renderContacts = (items: CareContactDto[], isBackup = false) => (
    <List disablePadding>
      {items.map(contact => (
        <ListItem key={contact.id} disableGutters>
          <ListItemAvatar><Avatar><DoctorIcon /></Avatar></ListItemAvatar>
          <ListItemText primary={contact.name} secondary={isBackup ? '健康管理师备选联系人' : '已授权医生'} />
          <Button size="small" variant={isBackup ? 'outlined' : 'contained'} disabled={openingConversation}
            onClick={() => openConversation(contact)}>
            {openingConversation ? '打开中…' : '打开会话'}
          </Button>
        </ListItem>
      ))}
    </List>
  );

  return (
    <>
      {compact ? <Button variant="outlined" startIcon={<ManagerIcon />} onClick={loadContacts}>
        {uiLabel("联系医护")}
      </Button> : <Paper variant="outlined" sx={{ p: 2 }}>
        <Box sx={{ display: 'flex', alignItems: { xs: 'stretch', sm: 'center' }, justifyContent: 'space-between', gap: 2, flexDirection: { xs: 'column', sm: 'row' } }}>
          <Box>
            <Typography variant="subtitle1">{uiLabel("需要医生帮助？")}</Typography>
            <Typography variant="body2" color="text.secondary">
              {uiLabel("选择已授权联系人，进入医患消息收件箱后由你手动发送内容。助手对话不会自动分享。")}
            </Typography>
          </Box>
          <Button variant="contained" color="primary" startIcon={<ManagerIcon />} onClick={loadContacts}>
            {uiLabel("转人工 / 联系医生")}
          </Button>
        </Box>
      </Paper>}

      <Dialog open={open} onClose={() => !openingConversation && setOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>{uiLabel("选择已授权的联系人")}</DialogTitle>
        <DialogContent>
          {error && <Alert severity="error" sx={{ mb: 2 }} action={<Button color="inherit" size="small" onClick={loadContacts}>{uiLabel("重试")}</Button>}>{error}</Alert>}
          {loadingContacts ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 3 }}><CircularProgress size={26} /></Box>
          ) : (
            <>
              {doctors.length > 0 && renderContacts(doctors)}
              {managers.length > 0 && <>
                {doctors.length > 0 && <Divider sx={{ my: 1 }} />}
                <Typography variant="subtitle2" color="text.secondary" sx={{ pt: doctors.length ? 0 : 1 }}>
                  {uiLabel("健康管理师（备选联系人）")}
                </Typography>
                {renderContacts(managers, true)}
              </>}
              {doctors.length === 0 && managers.length === 0 && !error && (
                <Typography color="text.secondary" sx={{ py: 2 }}>{uiLabel("当前没有可联系的已授权医生或健康管理师。")}</Typography>
              )}
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)} disabled={openingConversation}>{uiLabel("关闭")}</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
