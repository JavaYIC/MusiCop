// Common user-facing results when none of the configured sources can play a track.
export const playbackMessages = {
  guestPreview: '网易云对访客只开放试听，备用音源暂不可用。登录后会按账号权限重试。',
  accountPreview: '网易云对当前账号只开放试听，备用音源暂不可用。',
  unavailable: '暂未找到这首歌的完整音源。',
  network: '暂时无法连接音源，请检查网络后重试。',
} as const;
