import type { Account, MusicApi } from '../shared/contracts.js';
import { errorMessage, get, localizedMessage, message, setImage } from './dom.js';
import { clearLocalization, localize, localizeAttribute, t } from './i18n.js';

export class Login {
  private readonly dialog = get<HTMLDialogElement>('account-dialog');
  private readonly startButton = get<HTMLButtonElement>('start-login');
  private readonly signOutButton = get<HTMLButtonElement>('sign-out');
  private readonly qrImage = get<HTMLImageElement>('qr-image');
  private readonly qrWrap = get('qr-wrap');
  private readonly loginStatus = get('login-status');
  private account: Account | null = null;
  private accountVersion = 0;
  private restoring = true;
  private lookupFailed = false;
  private sessionId: string | undefined;
  private qrVersion = 0;
  private pollTimer: number | undefined;

  constructor(
    private readonly api: MusicApi,
    private readonly onAccountChange: () => void,
    private readonly notify: (text: string) => void,
    private readonly onLoginConfirmed: () => void,
  ) {
    this.resetPrompt();
    localizeAttribute(get('account-button'), 'aria-label', 'app.signIn');
    get('account-button').addEventListener('click', () => this.open());
    get('close-account').addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('close', () => { this.stopQr(); });
    this.startButton.addEventListener('click', () => { void this.startQr(); });
    this.signOutButton.addEventListener('click', () => { void this.signOut(); });
  }

  get connected(): boolean { return Boolean(this.account); }
  get current(): Readonly<Account> | null { return this.account ?? null; }
  get unavailable(): boolean { return this.lookupFailed; }

  async initialize(): Promise<void> {
    this.restoring = true;
    this.resetPrompt();
    const version = this.accountVersion;
    try {
      const account = await this.api.account();
      if (version === this.accountVersion) this.updateAccount(account);
    } catch (error) {
      if (version === this.accountVersion) {
        this.lookupFailed = true;
        this.notify(errorMessage(error, t('login.loadingAccountFailed')));
      }
    } finally {
      this.restoring = false;
      this.resetPrompt();
      if (this.dialog.open && document.activeElement === this.dialog) {
        (this.account ? this.signOutButton : this.startButton).focus();
      }
    }
  }

  open(): void {
    this.updateDialog();
    if (!this.dialog.open) this.dialog.showModal();
    if (this.account) this.signOutButton.focus();
    else this.startButton.focus();
  }

  private updateDialog(): void {
    get('login-panel').hidden = Boolean(this.account);
    get('signed-in-panel').hidden = !this.account;
    localize(get('account-heading'), this.account ? 'login.account' : 'login.title');
    const name = get('signed-in-name');
    if (this.account) localizedMessage(name, 'login.signedIn', { name: this.account.name });
    else message(name);
  }

  private updateAccount(account: Account | null): void {
    this.lookupFailed = false;
    const previousId = this.account?.id;
    this.account = account;
    const name = get('account-name');
    const avatar = get('account-avatar');
    const button = get('account-button');
    if (account) localizeAttribute(button, 'aria-label', 'app.account', { name: account.name });
    else localizeAttribute(button, 'aria-label', 'app.signIn');
    if (account) {
      clearLocalization(name);
      name.textContent = account.name;
    } else localize(name, 'ui.signIn');
    avatar.textContent = account?.name.slice(0, 1) || '';
    if (account?.avatar) {
      const image = document.createElement('img');
      image.alt = '';
      setImage(image, account.avatar);
      avatar.append(image);
    }
    this.updateDialog();
    if (account?.id !== previousId) this.onAccountChange();
  }

  private stopQr(): void {
    this.qrVersion += 1;
    window.clearTimeout(this.pollTimer);
    if (this.sessionId) void this.api.qrCancel(this.sessionId).catch(() => {});
    this.sessionId = undefined;
    this.qrWrap.hidden = true;
    setImage(this.qrImage);
    this.resetPrompt();
  }

  private resetPrompt(): void {
    localizedMessage(this.loginStatus, this.restoring ? 'login.restoring' : 'login.generateHelp');
    localize(this.startButton, 'login.generate');
    this.startButton.disabled = this.restoring;
  }

  private async startQr(): Promise<void> {
    if (this.restoring || this.account) return;
    this.stopQr();
    const version = this.qrVersion;
    this.startButton.disabled = true;
    localizedMessage(this.loginStatus, 'login.generating');
    try {
      const session = await this.api.qrStart();
      if (version !== this.qrVersion) {
        void this.api.qrCancel(session.sessionId).catch(() => {});
        return;
      }
      this.sessionId = session.sessionId;
      setImage(this.qrImage, session.image);
      this.qrWrap.hidden = false;
      localize(this.startButton, 'login.regenerate');
      localizedMessage(this.loginStatus, 'login.scan');
      this.schedulePoll(session.sessionId, version);
    } catch (error) {
      if (version === this.qrVersion) message(this.loginStatus, errorMessage(error, t('login.generateFailed')), true);
    } finally {
      if (version === this.qrVersion) this.startButton.disabled = false;
    }
  }

  private schedulePoll(sessionId: string, version: number, failures = 0): void {
    this.pollTimer = window.setTimeout(() => { void this.pollQr(sessionId, version, failures); }, 1800 + failures * 600);
  }

  private async pollQr(sessionId: string, version: number, failures: number): Promise<void> {
    try {
      const result = await this.api.qrCheck(sessionId);
      if (version !== this.qrVersion) return;
      if (result.status === 'confirmed') {
        const account = result.account ?? await this.api.account();
        if (version !== this.qrVersion) return;
        if (!account) throw new Error(t('login.profileUnavailable'));
        this.accountVersion += 1;
        this.stopQr();
        this.updateAccount(account);
        this.dialog.close();
        this.notify(t('login.signedIn', { name: account.name }));
        this.onLoginConfirmed();
        return;
      }
      if (result.status === 'expired') {
        this.stopQr();
        localizedMessage(this.loginStatus, 'login.expired', undefined, true);
        return;
      }
      localizedMessage(this.loginStatus, result.status === 'scanned' ? 'login.confirm' : 'login.scan');
      this.schedulePoll(sessionId, version);
    } catch (error) {
      if (version !== this.qrVersion) return;
      if (failures < 2) {
        localizedMessage(this.loginStatus, 'login.reconnecting');
        this.schedulePoll(sessionId, version, failures + 1);
      } else {
        this.stopQr();
        message(this.loginStatus, errorMessage(error, t('login.statusFailed')), true);
      }
    }
  }

  private async signOut(): Promise<void> {
    this.signOutButton.disabled = true;
    try {
      await this.api.logout();
      this.accountVersion += 1;
      this.updateAccount(null);
      this.dialog.close();
      this.notify(t('login.signedOut'));
    } catch (error) {
      message(get('signed-in-name'), errorMessage(error, t('login.signOutFailed')), true);
    } finally {
      this.signOutButton.disabled = false;
    }
  }
}
