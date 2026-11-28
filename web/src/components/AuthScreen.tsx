import { Eye, EyeOff } from 'lucide-react';
import { useState, type FormEvent, type InputHTMLAttributes } from 'react';
import { ApiError, api, setToken } from '../lib/api';
import { forgetAccount, savedAccounts, switchTo, takeNotice } from '../lib/accounts';
import type { User } from '../lib/types';
import { Avatar } from './Avatar';
import { Logo } from './Logo';

let notice: string | null | undefined;
/** Why the last session ended (e.g. the account was suspended); read once per page load. */
const loginNotice = () => (notice === undefined ? (notice = takeNotice()) : notice);

export function AuthScreen({ onAuthed }: { onAuthed: () => void }) {
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>('login');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [birthdate, setBirthdate] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(loginNotice);
  const [busy, setBusy] = useState(false);
  const accounts = savedAccounts();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mode === 'register' && password !== confirm) { setError('As senhas não são iguais.'); return; }
    setBusy(true);
    setError(null);
    try {
      const body = mode === 'login' ? { username, password } : { username, password, email, birthdate, displayName: displayName || undefined };
      const res = await api<{ token: string }>(`/auth/${mode}`, { body });
      setToken(res.token);
      onAuthed();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (mode === 'forgot') return <ForgotPassword initial={username} onBack={() => setMode('login')} />;

  return (
    <div className="auth">
      <form className="auth-card" onSubmit={submit}>
        <Logo size={64} className="logo-mark" />
        <h1>{mode === 'login' ? 'Bem-vindo de volta!' : 'Criar uma conta'}</h1>
        <p className="muted">{mode === 'login' ? 'Entre para continuar no Voka.' : 'Leva menos de um minuto.'}</p>
        {mode === 'register' && <label>E-mail<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" autoFocus /></label>}
        <label>{mode === 'login' ? 'Nome de usuário ou e-mail' : 'Nome de usuário'}
          <input value={username} onChange={(e) => setUsername(mode === 'register' ? e.target.value.toLowerCase().replace(/\s/g, '') : e.target.value)} autoFocus={mode === 'login'} required autoComplete="username" />
          {mode === 'register' && <small className="field-hint">Letras minúsculas, números, _ ou . (sem espaços). É o seu @ único.</small>}</label>
        {mode === 'register' && <label>Nome de exibição<input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Opcional" /></label>}
        <label>Senha<PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} required minLength={mode === 'register' ? 8 : 1} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label>
        {mode === 'register' && <label>Confirmar senha<PasswordInput value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" aria-invalid={!!confirm && confirm !== password} />
          {!!confirm && confirm !== password && <small className="field-hint bad">As senhas não são iguais.</small>}</label>}
        {mode === 'register' && <label>Data de nascimento<input type="date" value={birthdate} onChange={(e) => setBirthdate(e.target.value)} required max={new Date().toISOString().slice(0, 10)} /></label>}
        {mode === 'login' && <button type="button" className="link small" style={{ alignSelf: 'flex-start' }} onClick={() => { setMode('forgot'); setError(null); }}>Esqueceu a senha?</button>}
        {error && <p className="error">{error}</p>}
        {mode === 'register' && <small className="field-hint">Ao continuar, você aceita os <a href="/termos" target="_blank" rel="noreferrer">Termos de Uso</a> e a <a href="/privacidade" target="_blank" rel="noreferrer">Política de Privacidade</a>.</small>}
        <button className="btn primary block" disabled={busy}>{mode === 'login' ? 'Entrar' : 'Continuar'}</button>
        <button type="button" className="link" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(null); setConfirm(''); }}>
          {mode === 'login' ? 'Precisa de uma conta? Cadastre-se' : 'Já tem uma conta? Entrar'}
        </button>
        {accounts.length > 0 && (
          <div className="auth-accounts">
            <small className="muted">Contas salvas neste aparelho</small>
            {accounts.map((a) => (
              <div key={a.id} className="auth-account">
                <button type="button" onClick={() => switchTo(a)}>
                  <Avatar user={{ id: a.id, displayName: a.displayName, avatarUrl: a.avatarUrl }} size={32} />
                  <span><strong>{a.displayName}</strong><small>{a.username}</small></span>
                </button>
                <button type="button" className="link small" onClick={() => { forgetAccount(a.id); location.reload(); }}>Remover</button>
              </div>
            ))}
          </div>
        )}
      </form>
    </div>
  );
}

/** Two steps: ask for a code by e-mail, then type the code and a new password. */
function ForgotPassword({ initial, onBack }: { initial: string; onBack: () => void }) {
  const [step, setStep] = useState<'ask' | 'code' | 'password' | 'done'>('ask');
  const [who, setWho] = useState(initial);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setMsg(null);
    try { await fn(); } catch (e) { setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'Erro inesperado' }); } finally { setBusy(false); }
  }
  const ask = () => run(async () => {
    await api('/auth/forgot', { body: { username: who } });
    setStep('code');
    setMsg({ ok: true, text: 'Se essa conta existir e tiver e-mail confirmado, o código já está a caminho. Olhe também o spam.' });
  });

  return (
    <div className="auth">
      <form className="auth-card" onSubmit={(e) => {
        e.preventDefault();
        if (step === 'ask') { void ask(); return; }
        if (step === 'code') { void run(async () => { await api('/auth/reset/check', { body: { username: who, code } }); setStep('password'); }); return; }
        if (password !== confirm) { setMsg({ ok: false, text: 'As senhas não são iguais.' }); return; }
        void run(async () => { await api('/auth/reset', { body: { username: who, code, password } }); setStep('done'); });
      }}>
        <Logo size={64} className="logo-mark" />
        <h1>Recuperar senha</h1>
        {step === 'done'
          ? <>
            <p className="ok">Senha alterada! Já pode entrar com a nova senha.</p>
            <button type="button" className="btn primary block" onClick={onBack}>Ir para o login</button>
          </>
          : <>
            <p className="muted">{step === 'ask' ? 'Digite seu usuário ou e-mail. Mandamos um código de 6 números para o e-mail da conta.' : step === 'code' ? 'Digite o código de 6 números que chegou no e-mail.' : 'Código aceito! Agora escolha a nova senha.'}</p>
            <label>Nome de usuário ou e-mail<input value={who} onChange={(e) => setWho(e.target.value)} required autoFocus={step === 'ask'} autoComplete="username" readOnly={step !== 'ask'} /></label>
            {step === 'code' && <>
              <label>Código<input className="code-input" value={code} inputMode="numeric" maxLength={6} autoFocus autoComplete="one-time-code" placeholder="000000"
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></label>
            </>}
            {step === 'password' && <>
              <label>Nova senha<PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} autoComplete="new-password" /></label>
              <label>Confirmar nova senha<PasswordInput value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" aria-invalid={!!confirm && confirm !== password} />
                {!!confirm && confirm !== password && <small className="field-hint bad">As senhas não são iguais.</small>}</label>
            </>}
            {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
            <button className="btn primary block" disabled={busy || (step === 'code' && code.length !== 6)}>{step === 'ask' ? 'Enviar código' : step === 'code' ? 'Continuar' : 'Trocar senha'}</button>
            <div className="auth-links">
              {step === 'code' && <button type="button" className="link" disabled={busy} onClick={() => void ask()}>Reenviar código</button>}
              <button type="button" className="link" onClick={onBack}>Voltar ao login</button>
            </div>
          </>}
      </form>
    </div>
  );
}

/** Shown after sign-up until the 6-digit code sent by e-mail is typed in. */
/** Password field with an eye button that shows or hides what was typed. */
export function PasswordInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const [show, setShow] = useState(false);
  return (
    <span className="password-field">
      <input {...props} type={show ? 'text' : 'password'} />
      <button type="button" tabIndex={-1} title={show ? 'Esconder senha' : 'Mostrar senha'} aria-label={show ? 'Esconder senha' : 'Mostrar senha'} onClick={() => setShow(!show)}>
        {show ? <EyeOff size={18} /> : <Eye size={18} />}
      </button>
    </span>
  );
}

export function VerifyEmailScreen({ me, onVerified, onLogout }: { me: User; onVerified: () => void; onLogout: () => void }) {
  const [code, setCode] = useState('');
  const [email, setEmail] = useState(me.email ?? '');
  const [editing, setEditing] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setMsg(null);
    try { await fn(); } catch (e) { setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'Erro inesperado' }); } finally { setBusy(false); }
  }

  return (
    <div className="auth">
      <form className="auth-card" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('/users/@me/email/verify', { body: { code } }); onVerified(); }); }}>
        <Logo size={64} className="logo-mark" />
        <h1>Confirme seu e-mail</h1>
        {editing
          ? <>
            <p className="muted">Corrija o endereço e mandamos um código novo.</p>
            <label>E-mail<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
            <button type="button" className="btn primary block" disabled={busy} onClick={() => void run(async () => {
              await api('/users/@me/email', { method: 'PUT', body: { email } });
              setEditing(false);
              setMsg({ ok: true, text: 'Código enviado para o novo e-mail.' });
            })}>Salvar e enviar código</button>
            <button type="button" className="link" onClick={() => setEditing(false)}>Cancelar</button>
          </>
          : <>
            <p className="muted">Mandamos um código de 6 números para <strong>{email}</strong>. Ele vale por 15 minutos.</p>
            <label>Código<input className="code-input" value={code} inputMode="numeric" maxLength={6} autoFocus autoComplete="one-time-code" placeholder="000000"
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></label>
            {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
            <button className="btn primary block" disabled={busy || code.length !== 6}>Confirmar</button>
            <div className="auth-links">
              <button type="button" className="link" disabled={busy} onClick={() => void run(async () => {
                await api('/users/@me/email/resend', { method: 'POST' });
                setMsg({ ok: true, text: 'Código reenviado. Olhe também a caixa de spam.' });
              })}>Reenviar código</button>
              <button type="button" className="link" onClick={() => { setEditing(true); setMsg(null); }}>Trocar e-mail</button>
              <button type="button" className="link" onClick={onLogout}>Sair</button>
            </div>
          </>}
        {editing && msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
      </form>
    </div>
  );
}
