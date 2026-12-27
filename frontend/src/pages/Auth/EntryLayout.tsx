import { useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useSelector } from 'react-redux';
import {
  ArrowForwardRounded, ChevronRightRounded, CloseRounded, ContrastRounded, LanguageRounded, LockOutlined,
} from '@mui/icons-material';
import BrandMark from '../../components/common/BrandMark';
import { Back } from '../../components/common/LineIcons';
import { useInterface } from '../../interface/InterfaceProvider';
import LanguageSwitch from '../../interface/LanguageSwitch';
import type { RootState } from '../../store';
import stride from './assets/stride.webp';
import './entry.css';

function EntryDialog({ id, title, children, dialogRef }: {
  id: string;
  title: string;
  children: ReactNode;
  dialogRef: React.RefObject<HTMLDialogElement>;
}) {
  const { text } = useInterface();
  return (
    <dialog ref={dialogRef} className="entry-dialog" aria-labelledby={id}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <div>
        <div className="entry-dialog-heading">
          <h2 id={id}>{title}</h2>
          <button type="button" aria-label={text('关闭', 'Close')} onClick={() => dialogRef.current?.close()}>
            <CloseRounded />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

function EntryAppearance() {
  const { preferences, patientPalette, setPatientPalette, save, text } = useInterface();
  const signedIn = useSelector((state: RootState) => Boolean(state.auth.user?.id));
  const [failed, setFailed] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const label = text('外观', 'Appearance');
  const content = <><ContrastRounded /><span>{label}</span></>;
  // Signed-in appearance belongs to the account settings and their normal save flow.
  if (signedIn) return <Link className="entry-appearance" to="/app/settings" aria-label={label}>{content}</Link>;

  const modes = [
    ['auto', text('跟随系统', 'System')], ['light', text('浅色', 'Light')], ['dark', text('深色', 'Dark')],
  ] as const;
  const colors = [['peach', text('樱花粉', 'Cherry Blossom')], ['candy', text('梦幻糖果色', 'Dreamy Candy')]] as const;
  return <>
    <button className="entry-appearance" type="button" aria-label={label} aria-haspopup="dialog"
      onClick={() => dialog.current?.showModal()}>{content}</button>
    <EntryDialog dialogRef={dialog} id={titleId} title={label}>
      <fieldset>
        <legend>{text('显示模式', 'Display')}</legend>
        <div className="entry-choices">
          {modes.map(([theme, name]) => <button key={theme} type="button" aria-pressed={preferences.theme === theme}
            onClick={() => {
              setFailed(false);
              void save({ theme }).catch(() => setFailed(true));
            }}>{name}</button>)}
        </div>
        {failed && <p role="alert">{text('显示模式未保存，请重试。', 'Could not save the display mode. Try again.')}</p>}
      </fieldset>
      <fieldset>
        <legend>{text('界面配色', 'Color theme')}</legend>
        <div className="entry-choices">
          {colors.map(([key, name]) => <button key={key} type="button" aria-pressed={patientPalette === key}
            onClick={() => setPatientPalette(key)}>{name}</button>)}
        </div>
      </fieldset>
    </EntryDialog>
  </>;
}

function EntryFooter() {
  const { text } = useInterface();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  return (
    <footer className="entry-footer">
      <p><LockOutlined />{text('医疗资料按角色授权访问', 'Health record access depends on your role.')}</p>
      <button className="entry-link" type="button" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
        {text('适用角色与功能', 'Roles and features')}<ChevronRightRounded />
      </button>
      <EntryDialog dialogRef={dialog} id={titleId} title={text('关于 RehabAssist', 'About RehabAssist')}>
        <p>{text('患者、医生和康复治疗师使用同一个入口。登录后，平台按账号权限打开相应工作台。',
          'Patients, doctors and rehabilitation therapists share one sign-in. Your account determines your workspace.')}</p>
        <h3>{text('康复计划和待办', 'Plans and tasks')}</h3>
        <p>{text('患者查看已发布的训练安排，记录完成情况。', 'Patients can review published plans and record training.')}</p>
        <h3>{text('随访和医患沟通', 'Follow-ups and messages')}</h3>
        <p>{text('患者反馈近况，医生和康复治疗师跟进随访。', 'Patients share updates with doctors and rehabilitation therapists.')}</p>
        <h3>{text('健康档案和设备记录', 'Health and device records')}</h3>
        <p>{text('根据账号权限，查看健康档案和设备采集的记录。', 'Your role determines which health records and device readings you can view.')}</p>
      </EntryDialog>
    </footer>
  );
}

export function CreateAccount({ href }: { href: string }) {
  const { text } = useInterface();
  return (
    <div className="entry-secondary">
      {text('还没有账号？', 'New to RehabAssist?')}
      <a className="entry-link" href={href}>{text('创建账号', 'Create an account')}<ChevronRightRounded /></a>
    </div>
  );
}

export function MedVaultLabel({ retry = false }: { retry?: boolean }) {
  const { text } = useInterface();
  return <>
    {retry ? text('重新使用 MedVault 登录', 'Try MedVault again') : text('使用 MedVault 账号登录', 'Sign in with MedVault')}
    <ArrowForwardRounded />
  </>;
}

export default function EntryLayout({ variant, children }: {
  variant: 'home' | 'auth' | 'legacy' | 'pending';
  children: ReactNode;
}) {
  const { text } = useInterface();
  return (
    <div className={`entry-shell entry-${variant}`}>
      <header className="entry-header">
        {variant === 'home' ? (
          <Link className="entry-brand" to="/">
            <BrandMark />
            RehabAssist<span>{text('康复平台', 'Rehabilitation Platform')}</span>
          </Link>
        ) : (
          <Link className="entry-link" to="/"><Back />{text('返回首页', 'Back to home')}</Link>
        )}
        <div className="entry-tools">
          <LanguageSwitch startIcon={<LanguageRounded />} />
          <EntryAppearance />
        </div>
      </header>
      <main className="entry-main">
        {variant !== 'pending' && (
          <div className="entry-art" aria-hidden="true">
            <img src={stride} alt="" width={1350} height={780} decoding="async" />
          </div>
        )}
        <div className="entry-content">{children}</div>
      </main>
      <EntryFooter />
    </div>
  );
}
