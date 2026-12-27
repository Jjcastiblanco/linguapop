import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useAccount, useServices } from '../../composition/context';
import { clientVersionGate, deleteAccount, signOut } from '../../stores';
import { t, type TextKey } from '../../i18n';
import { CaptchaWidget } from '../../ui/CaptchaWidget';
import { Modal } from '../../ui/Modal';
import styles from './ProfileScreen.module.css';

type Mode = 'signUp' | 'signIn';

/**
 * Cuenta de la persona (5.2): crear cuenta, iniciar y cerrar sesión con correo y contraseña. Sin
 * sesión la app sigue como invitado; no se muestra si la plataforma no tiene servicio de cuentas.
 */
export function AccountCard() {
  const { composition, toast, progress, clientVersion } = useServices();
  const { auth, captchaSiteKey } = composition;
  const account = useAccount();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>('signUp');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TextKey | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  // Turnstile (11.3): un token por intento; `captchaReset` pide uno nuevo tras cada envío.
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);
  const [captchaFailed, setCaptchaFailed] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<TextKey | null>(null);
  const [unsynced, setUnsynced] = useState<number | null>(null);

  // El permiso para hablar con Nova (14.4): se ofrece retirarlo si está dado, aunque Nova se haya apagado. Si no se
  // pudo comprobar también se ofrece donde Nova funciona: retirar de más no hace daño.
  const [novaAllowed, setNovaAllowed] = useState(false);
  const [confirmNova, setConfirmNova] = useState(false);
  const [novaError, setNovaError] = useState(false);
  const { novaConsent, novaIa } = composition;
  const accountId = account?.id;
  useEffect(() => {
    setNovaAllowed(false);
    if (!accountId) return;
    let current = true;
    novaConsent.accepted().then(
      (version) => current && setNovaAllowed(version !== null),
      () => current && setNovaAllowed(novaIa),
    );
    return () => {
      current = false;
    };
  }, [novaConsent, novaIa, accountId]);

  if (!auth.available()) return null;

  const close = () => {
    setOpen(false);
    setError(null);
    setErrorDetail(null);
    setPassword('');
    setCaptchaFailed(false);
    setCaptchaToken(null); // el widget se desmonta con la hoja: su token ya no vale
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setErrorDetail(null);
    const result = await auth[mode](email.trim(), password, captchaToken ?? undefined);
    setBusy(false);
    if (captchaSiteKey) setCaptchaReset((n) => n + 1); // el token ya se gastó
    if (result.kind === 'failed') return setError(`account.error.${result.reason}`);
    close();
    toast.getState().show(t('account.welcome'));
  }

  async function google() {
    if (busy) return;
    setBusy(true);
    setError(null);
    setErrorDetail(null);
    const result = await auth.signInWithGoogle();
    // En la web, si va bien la página se va a Google; solo hay que seguir aquí si algo falló.
    if (result.kind === 'redirecting') return;
    setBusy(false);
    if (result.kind === 'failed') {
      setErrorDetail(result.detail ?? null);
      return setError(`account.error.${result.reason}`);
    }
    if (result.kind === 'cancelled') return toast.getState().show(t('account.google.cancelled'));
    close();
    toast.getState().show(t('account.welcome'));
  }

  async function leave(force = false) {
    if (busy) return;
    setBusy(true);
    // Una app vieja no envía lo pendiente al salir (AD-36). Si aún no se sabe la mínima, se pregunta
    // antes: si no, lo pendiente parecería sin guardar y «perderlo» borraría lo que sí se enviaría.
    if (!clientVersion.getState().known) await clientVersion.getState().refresh();
    const gate = clientVersionGate(clientVersion);
    const result = await signOut(composition, progress, { force, gate });
    setBusy(false);
    if (result.kind === 'unsynced') return setUnsynced(result.pending);
    setUnsynced(null);
    if (result.kind === 'failed') toast.getState().show(t('account.error.error'));
  }

  async function remove() {
    if (busy) return;
    setBusy(true);
    setDeleteError(null);
    const result = await deleteAccount(composition, progress);
    setBusy(false);
    if (result.kind === 'failed') return setDeleteError(`account.delete.error.${result.reason}`);
    setConfirmDelete(false);
    toast.getState().show(t('account.delete.done'));
  }

  function closeNova() {
    setConfirmNova(false);
    setNovaError(false);
  }

  async function withdrawNova() {
    if (busy) return;
    setBusy(true);
    setNovaError(false);
    try {
      await novaConsent.withdraw();
      setNovaAllowed(false);
      closeNova();
      toast.getState().show(t('account.nova.done'));
    } catch {
      setNovaError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.card} aria-label={t('account.title')}>
      <div className={styles.row}>
        <span style={{ fontSize: 30 }} aria-hidden="true">
          👤
        </span>
        <div style={{ flex: 1 }}>
          <b>{t('account.title')}</b>
          <div className={styles.muted}>
            {account ? t('account.signedIn', { email: account.email ?? '' }) : t('account.guest')}
          </div>
        </div>
      </div>

      {!account && (
        <div className={styles.row}>
          <button type="button" className={styles.btn} onClick={() => setOpen(true)}>
            {t('account.open')}
          </button>
        </div>
      )}

      {account && (
        <div className={styles.row}>
          <button type="button" className={styles.btn} disabled={busy} onClick={() => void leave()}>
            {t('account.signOut')}
          </button>
          <button
            type="button"
            className={styles.btn}
            style={{ color: 'var(--bad)', borderColor: 'var(--bad)' }}
            onClick={() => setConfirmDelete(true)}
          >
            {t('account.delete')}
          </button>
        </div>
      )}

      {account && novaAllowed && (
        <div className={styles.row}>
          <button type="button" className={styles.btn} onClick={() => setConfirmNova(true)}>
            {t('account.nova')}
          </button>
        </div>
      )}

      {confirmNova && account && (
        <Modal title={t('account.nova.title')} onClose={closeNova}>
          <p className={styles.muted}>{t('account.nova.text')}</p>
          {novaError && (
            <p className={styles.muted} role="alert">
              {t('account.nova.error')}
            </p>
          )}
          <div className={styles.sheet}>
            <button
              type="button"
              className={styles.danger}
              disabled={busy}
              onClick={() => void withdrawNova()}
            >
              {busy ? t('account.sending') : t('account.nova.confirm')}
            </button>
            <button type="button" className={styles.btn} onClick={closeNova}>
              {t('practice.cancel')}
            </button>
          </div>
        </Modal>
      )}

      {unsynced !== null && account && (
        <Modal title={t('account.signOut.title')} onClose={() => setUnsynced(null)}>
          <p className={styles.muted}>{t('account.signOut.text', { count: unsynced })}</p>
          <div className={styles.sheet}>
            <button type="button" className={styles.btn} onClick={() => setUnsynced(null)}>
              {t('account.signOut.wait')}
            </button>
            <button
              type="button"
              className={styles.danger}
              disabled={busy}
              onClick={() => void leave(true)}
            >
              {t('account.signOut.force')}
            </button>
          </div>
        </Modal>
      )}

      {confirmDelete && account && (
        <Modal
          title={t('account.delete.title')}
          onClose={() => {
            setConfirmDelete(false);
            setDeleteError(null);
          }}
        >
          <p className={styles.muted}>{t('account.delete.text')}</p>
          {deleteError && (
            <p className={styles.muted} role="alert">
              {t(deleteError)}
            </p>
          )}
          <div className={styles.sheet}>
            <button
              type="button"
              className={styles.danger}
              disabled={busy}
              onClick={() => void remove()}
            >
              {busy ? t('account.sending') : t('account.delete.confirm')}
            </button>
            <button
              type="button"
              className={styles.btn}
              onClick={() => {
                setConfirmDelete(false);
                setDeleteError(null);
              }}
            >
              {t('practice.cancel')}
            </button>
          </div>
        </Modal>
      )}

      {open && (
        <Modal title={t(`account.${mode}.title`)} onClose={close}>
          <form className={styles.sheet} onSubmit={(e) => void submit(e)}>
            {auth.googleAvailable() && (
              <>
                <button
                  type="button"
                  className={styles.btn}
                  disabled={busy}
                  onClick={() => void google()}
                >
                  {busy ? t('account.google.opening') : t('account.google')}
                </button>
                <p className={styles.muted}>{t('account.or')}</p>
              </>
            )}
            <input
              type="email"
              value={email}
              autoComplete="email"
              aria-label={t('account.email')}
              placeholder={t('account.email')}
              onChange={(e) => setEmail(e.target.value)}
            />
            <input
              type="password"
              value={password}
              autoComplete={mode === 'signUp' ? 'new-password' : 'current-password'}
              aria-label={t('account.password')}
              placeholder={t('account.password')}
              onChange={(e) => setPassword(e.target.value)}
            />
            {error && (
              <p className={styles.muted} role="alert">
                {t(error)}
                {errorDetail && <small className={styles.muted}> ({errorDetail})</small>}
              </p>
            )}
            {captchaSiteKey && (
              <>
                <CaptchaWidget
                  siteKey={captchaSiteKey}
                  resetSignal={captchaReset}
                  onToken={(token) => {
                    setCaptchaToken(token);
                    if (token) setCaptchaFailed(false);
                  }}
                  onUnavailable={() => setCaptchaFailed(true)}
                />
                {captchaFailed && (
                  <p className={styles.muted} role="alert">
                    {t('account.captcha.unavailable')}
                  </p>
                )}
              </>
            )}
            <button
              type="submit"
              className={styles.btn}
              disabled={busy || !email.trim() || !password || (!!captchaSiteKey && !captchaToken)}
            >
              {busy ? t('account.sending') : t(`account.submit.${mode}`)}
            </button>
            <button
              type="button"
              className={styles.btn}
              onClick={() => {
                setMode(mode === 'signUp' ? 'signIn' : 'signUp');
                setError(null);
                if (captchaSiteKey) setCaptchaReset((n) => n + 1);
              }}
            >
              {mode === 'signUp' ? t('account.switch.toSignIn') : t('account.switch.toSignUp')}
            </button>
            <p className={styles.muted}>
              {t('legal.notice')} <Link to="/terminos">{t('legal.terms')}</Link>
              {' · '}
              <Link to="/privacidad">{t('legal.privacy')}</Link>
            </p>
          </form>
        </Modal>
      )}
    </section>
  );
}
