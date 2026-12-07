import type { Account, MusicApi } from '../shared/contracts.js';
import { errorMessage, get, message, setImage } from './dom.js';

export class Login {
  private readonly dialog = get<HTMLDialogElement>('account-dialog');
  private readonly startButton = get<HTMLButtonElement>('start-login');
  private readonly signOutButton = get<HTMLButtonElement>('sign-out');
  private readonly qrImage = get<HTMLImageElement>('qr-image');
  private readonly qrWrap = get('qr-wrap');
  private readonly loginStatus = get('login-status');
  private account: Account | null = null;
  private accountVersion = 0;
  private sessionId: string | undefined;
  private qrVersion = 0;
  private pollTimer: number | undefined;

  constructor(
    private readonly api: MusicApi,
    private readonly onAccountChange: () => void,
    private readonly notify: (text: string) => void,
    private readonly onLoginConfirmed: () => void,
  ) {
    get('account-button').addEventListener('click', () => this.open());
    get('close-account').addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('close', () => { this.stopQr(); });
    this.startButton.addEventListener('click', () => { void this.startQr(); });
    this.signOutButton.addEventListener('click', () => { void this.signOut(); });
  }

  get connected(): boolean { return Boolean(this.account); }

  async initialize(): Promise<void> {
    const version = this.accountVersion;
    try {
      const account = await this.api.account();
      if (version === this.accountVersion) this.updateAccount(account);
    } catch (error) {
      if (version === this.accountVersion) this.notify(errorMessage(error, '无法读取本机登录状态。'));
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
    get('account-heading').textContent = this.account ? '网易云账号' : '网易云扫码登录';
    get('signed-in-name').textContent = this.account ? `已登录 · ${this.account.name}` : '';
  }

  private updateAccount(account: Account | null): void {
    const previousId = this.account?.id;
    this.account = account;
    const name = get('account-name');
    const avatar = get('account-avatar');
    name.textContent = account?.name ?? '登录网易云';
    avatar.textContent = account?.name.slice(0, 1) || '♪';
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
    message(this.loginStatus, '选择生成二维码以连接网易云音乐。');
    this.startButton.textContent = '生成二维码';
    this.startButton.disabled = false;
  }

  private async startQr(): Promise<void> {
    this.stopQr();
    const version = this.qrVersion;
    this.startButton.disabled = true;
    message(this.loginStatus, '正在生成二维码…');
    try {
      const session = await this.api.qrStart();
      if (version !== this.qrVersion) {
        void this.api.qrCancel(session.sessionId).catch(() => {});
        return;
      }
      this.sessionId = session.sessionId;
      setImage(this.qrImage, session.image);
      this.qrWrap.hidden = false;
      this.startButton.textContent = '重新生成';
      message(this.loginStatus, '请用网易云音乐 App 扫码。');
      this.schedulePoll(session.sessionId, version);
    } catch (error) {
      if (version === this.qrVersion) message(this.loginStatus, errorMessage(error, '二维码生成失败，请重试。'), true);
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
        if (!account) throw new Error('未能读取登录后的账号，请重新扫码。');
        this.accountVersion += 1;
        this.stopQr();
        this.updateAccount(account);
        this.dialog.close();
        this.notify(`已登录 · ${account.name}`);
        this.onLoginConfirmed();
        return;
      }
      if (result.status === 'expired') {
        this.stopQr();
        message(this.loginStatus, '二维码已过期，请重新生成。', true);
        return;
      }
      message(this.loginStatus, result.status === 'scanned' ? '已扫码，请在手机上确认登录。' : '请用网易云音乐 App 扫码。');
      this.schedulePoll(sessionId, version);
    } catch (error) {
      if (version !== this.qrVersion) return;
      if (failures < 2) {
        message(this.loginStatus, '正在重新连接扫码服务…');
        this.schedulePoll(sessionId, version, failures + 1);
      } else {
        this.stopQr();
        message(this.loginStatus, errorMessage(error, '无法检测扫码状态，请重新生成二维码。'), true);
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
      this.notify('已退出网易云账号。');
    } catch (error) {
      get('signed-in-name').textContent = errorMessage(error, '退出失败，请重试。');
    } finally {
      this.signOutButton.disabled = false;
    }
  }
}
