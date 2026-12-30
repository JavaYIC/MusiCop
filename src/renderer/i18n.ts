import { playbackMessages } from '../shared/playback.js';
import { appMessages } from './components/messages.js';
import { messages } from './messages.js';
import { favoriteMessages } from './favorite-messages.js';

export type Language = 'zh-CN' | 'en';
const dictionary = { ...messages, ...appMessages, ...favoriteMessages };
export type MessageKey = keyof typeof dictionary;
export type MessageParams = Readonly<Record<string, string | number>>;
type Attribute = 'aria-label' | 'title' | 'placeholder' | 'alt';
type Property = Attribute | 'text';

const attributes: readonly Attribute[] = ['aria-label', 'title', 'placeholder', 'alt'];
const selector = ['[data-i18n]', ...attributes.map(attribute => `[data-i18n-${attribute}]`)].join(',');
const storageKey = 'musicop.language';
const listeners = new Set<(language: Language) => void>();
const argumentsByElement = new WeakMap<Element, Partial<Record<Property, MessageParams>>>();

export function isLanguage(value: unknown): value is Language {
  return value === 'zh-CN' || value === 'en';
}

function browserLanguage(): Language {
  return /^zh(?:[-_]|$)/i.test(navigator.language) ? 'zh-CN' : 'en';
}

function storedLanguage(): Language | undefined {
  try {
    const stored = localStorage.getItem(storageKey);
    return isLanguage(stored) ? stored : undefined;
  } catch { return undefined; }
}

let current = storedLanguage() ?? browserLanguage();

export function getLanguage(): Language { return current; }

export function t(key: MessageKey, params?: MessageParams): string {
  const template = dictionary[key][current === 'zh-CN' ? 0 : 1];
  return params ? template.replace(/\{([a-zA-Z][\w]*)\}/g, (token, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : token) : template;
}

function keyAttribute(property: Property): string {
  return property === 'text' ? 'data-i18n' : `data-i18n-${property}`;
}

function setLocalizedValue(element: Element, property: Property, key: MessageKey, params?: MessageParams): void {
  const value = t(key, params);
  if (property === 'text') element.textContent = value;
  else element.setAttribute(property, value);
}

function bind(element: Element, property: Property, key: MessageKey, params?: MessageParams): void {
  const stored = argumentsByElement.get(element) ?? {};
  if (params) {
    stored[property] = params;
    argumentsByElement.set(element, stored);
  } else {
    delete stored[property];
  }
  element.setAttribute(keyAttribute(property), key);
  setLocalizedValue(element, property, key, params);
}

export function localize(element: Element, key: MessageKey, params?: MessageParams): void {
  bind(element, 'text', key, params);
}

export function localizeAttribute(element: Element, attribute: Attribute, key: MessageKey, params?: MessageParams): void {
  bind(element, attribute, key, params);
}

export function clearLocalization(element: Element, property: Property = 'text'): void {
  element.removeAttribute(keyAttribute(property));
  const stored = argumentsByElement.get(element);
  if (stored) delete stored[property];
}

export function translateDocument(): void {
  document.documentElement.lang = current;
  for (const element of document.querySelectorAll(selector)) {
    for (const property of ['text', ...attributes] as const) {
      const key = element.getAttribute(keyAttribute(property));
      if (key && Object.hasOwn(dictionary, key)) {
        setLocalizedValue(element, property, key as MessageKey, argumentsByElement.get(element)?.[property]);
      }
    }
  }
}

export function setLanguage(value: Language): void {
  if (!isLanguage(value)) return;
  const changed = value !== current;
  current = value;
  try { localStorage.setItem(storageKey, value); } catch { /* The appearance store still persists the selection. */ }
  if (!changed) return;
  translateDocument();
  for (const listener of listeners) listener(current);
}

export function onLanguageChange(listener: (language: Language) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const knownApiMessages: Readonly<Record<string, string>> = {
  '输入内容无效。': 'Invalid input.',
  '请求的项目编号无效。': 'Invalid item ID.',
  '请求来源无效。': 'Invalid request source.',
  '操作失败，请稍后重试。': 'The operation failed. Try again later.',
  '无法搜索本地插件。': 'Could not search local plugins.',
  '暂时无法搜索网易云。': 'NetEase search is temporarily unavailable.',
  '暂时无法读取网易云歌单。': 'NetEase playlists are temporarily unavailable.',
  '音源插件已移除。': 'The source plugin has been removed.',
  '未知的歌曲来源。': 'Unknown track source.',
  '播放器窗口已关闭。': 'The player window is closed.',
  '找不到该歌单。': 'Playlist not found.',
  '不支持该窗口操作。': 'This window action is not supported.',
  '网易云项目编号无效。': 'Invalid NetEase item ID.',
  '网易云音乐': 'NetEase Cloud Music',
  '网易云音乐 · 同录音其他发行': 'NetEase Cloud Music · Same recording, alternate release',
  '酷我直连': 'Kuwo Direct',
  '酷我音乐': 'Kuwo Music',
  'GD 音乐台': 'GD Music',
  '扫码登录仅在 iOS 应用中可用。': 'QR sign-in is available in the iOS app.',
  '请在 MusiCop iOS 应用中扫码登录。': 'Sign in with a QR code in the MusiCop iOS app.',
  'iOS 版暂不支持桌面音源插件。': 'Desktop source plugins are unavailable on iOS.',
  '这首歌在 iOS 版暂无可用音源。': 'No playable source is available for this track on iOS.',
  '网易云音乐未返回可用数据。': 'NetEase Cloud Music did not return usable data.',
  '暂时无法确认扫码状态。': 'Could not check the QR sign-in status right now.',
  '未能保存网易云登录状态，请重新扫码。': 'Could not save the NetEase session. Scan a new QR code.',
  '暂时无法读取网易云账号。': 'Could not read your NetEase account right now.',
  '暂时无法退出网易云账号，请重试。': 'Could not sign out of NetEase. Try again.',
  '网易云登录已失效，请重新扫码。': 'Your NetEase session expired. Scan a new QR code.',
  '网易云拒绝了本次请求。': 'NetEase rejected the request.',
  '网易云请求过于频繁，请稍后再试。': 'Too many requests to NetEase. Try again later.',
  '网易云服务暂时无法连接，请稍后重试。': 'NetEase is temporarily unreachable. Try again later.',
  '网易云响应超时，请检查网络后重试。': 'NetEase timed out. Check your connection and try again.',
  '请输入歌曲或歌手。': 'Enter a song or artist.',
  '搜索内容最多支持 120 个字符。': 'Search terms can be up to 120 characters.',
  '登录状态已变更，请重新打开歌曲。': 'Your sign-in status changed. Open the track again.',
  '登录状态已变更，请重新打开歌单。': 'Your sign-in status changed. Open the playlist again.',
  [playbackMessages.guestPreview]: 'NetEase offers guests a preview. No alternate source is available. Sign in to try with your account.',
  [playbackMessages.accountPreview]: 'NetEase offers this account a preview. No alternate source is available.',
  [playbackMessages.unavailable]: 'No full track is available right now.',
  [playbackMessages.network]: 'Could not reach the source. Check your connection and try again.',
  '本地音乐': 'Local music',
  '网易云未提供有效的扫码凭据，请刷新二维码。': 'NetEase did not return a valid sign-in code. Generate a new QR code.',
  '二维码已取消，请重新生成。': 'The QR code was canceled. Generate a new one.',
  '网易云二维码生成失败，请重试。': 'Could not generate the NetEase QR code. Try again.',
  '网易云没有返回有效登录信息，请重新扫码。': 'NetEase did not return a valid session. Scan a new QR code.',
  '网易云没有确认登录，请重新扫码。': 'NetEase did not confirm sign-in. Scan a new QR code.',
  '系统凭据加密暂不可用，本次登录没有保存。': 'Secure credential storage is unavailable. The session was not saved.',
  '无法保存加密登录信息，请检查应用数据目录后重试。': 'Could not save the encrypted session. Check the app data folder and try again.',
  '无法删除本地登录信息，请检查应用数据目录后重试。': 'Could not remove the local session. Check the app data folder and try again.',
  '音源没有返回可识别的音频。': 'The source did not return a supported audio format.',
  '音源暂时不可用。': 'The audio source is temporarily unavailable.',
  '音源地址格式有误。': 'Invalid audio source address.',
  '音频文件超过支持的大小。': 'The audio file is too large.',
  '请选择可写入的普通文件。': 'Choose a writable file.',
  '下载地址已失效，请重新播放这首歌。': 'The download link expired. Play the track again.',
  '已有一首歌正在下载。': 'A track is already downloading.',
  '音源没有返回完整的下载文件。': 'The source did not return the complete file.',
  '请选择与音频格式一致的文件扩展名。': 'Choose a file extension that matches the audio format.',
  '下载时发现音频格式已变更。': 'The source changed the audio format during download.',
  '下载文件不完整，请重试。': 'The download is incomplete. Try again.',
  '下载目标在保存期间发生了变化，请重新选择。': 'The destination changed while saving. Choose it again.',
  '下载失败，请检查网络和保存位置后重试。': 'Download failed. Check your connection and save location, then try again.',
  '音源暂时不可下载。': 'Downloads are temporarily unavailable from this source.',
  '插件文件应为不超过 512 KB 的普通文件。': 'Choose a regular plugin file no larger than 512 KB.',
  'LX 音源应为不超过 2 MB 的 UTF-8 脚本。': 'Choose a UTF-8 LX source script no larger than 2 MB.',
  'LX 音源缺少有效的 @name 或 @version。': 'The LX source needs a valid @name and @version.',
  '此脚本未能在隔离环境中初始化支持的 musicUrl 音源。': 'The script could not initialize a supported musicUrl source in the sandbox.',
  '无法保存 LX 音源，请检查本地存储后重试。': 'Could not save the LX source. Check local storage and try again.',
  '无法移除 LX 音源，请检查本地存储后重试。': 'Could not remove the LX source. Check local storage and try again.',
  '插件文件读写期间发生变化，请重试。': 'The plugin file changed while being read. Try again.',
  '插件清单应为有效的 UTF-8 JSON 文件。': 'Use a valid UTF-8 JSON plugin manifest.',
  '无法读取插件文件，请确认文件可以打开。': 'Could not read the plugin file. Check that it can be opened.',
  '无法保存插件，请检查本地存储后重试。': 'Could not save the plugin. Check local storage and try again.',
  '无法移除插件，请检查本地存储后重试。': 'Could not remove the plugin. Check local storage and try again.',
  '无法打开本地插件目录。': 'Could not open the local plugin folder.',
  '当前版本支持 apiVersion 为 1 的 catalog 和 resolver 插件。': 'This version supports catalog and resolver plugins with apiVersion 1.',
  '请等歌曲下载完成后再重试升级。': 'Wait for your track to finish downloading, then retry the update.',
  '请先保存本机更改，再重试升级。': 'Save your local changes before retrying the update.',
  '更新失败，请重试。': 'Update failed. Try again.',
};

export function translateApiMessage(value: string, fallback = 'The operation failed. Try again later.'): string {
  if (current === 'zh-CN' || !/[\u3400-\u9fff]/u.test(value)) return value;
  const translated = knownApiMessages[value];
  if (translated) return translated;
  const notices = value.replace(/。\s+/gu, '。\n').split('\n');
  if (notices.length > 1) return [...new Set(notices.map(notice => translateApiMessage(notice, fallback)))].join(' ');
  return fallback;
}

window.addEventListener('storage', event => {
  if (event.key === storageKey && isLanguage(event.newValue)) setLanguage(event.newValue);
});

translateDocument();
