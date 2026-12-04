import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { SettingsApi } from '../shared/ipc';
import { SETTINGS_CH } from '../shared/settingsChannels';

function subscribe<T>(channel: string, cb: (v: T) => void): () => void {
  const handler = (_e: IpcRendererEvent, v: T) => cb(v);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api: SettingsApi = {
  // Inlined rather than imported: a sandboxed preload can't require a shared chunk.
  platform: process.platform === 'darwin' ? 'mac' : process.platform === 'linux' ? 'linux' : 'win',
  getSettings: () => ipcRenderer.invoke(SETTINGS_CH.get),
  setSettings: (patch) => ipcRenderer.invoke(SETTINGS_CH.set, patch),
  onSettings: (cb) => subscribe(SETTINGS_CH.changed, cb),
  getStatus: () => ipcRenderer.invoke(SETTINGS_CH.status),
  onStatus: (cb) => subscribe(SETTINGS_CH.statusChanged, cb),
  setEnabled: (on) => ipcRenderer.invoke(SETTINGS_CH.setEnabled, on),
  previewPing: (id) => ipcRenderer.invoke(SETTINGS_CH.preview, id),
  previewEmote: (ref) => ipcRenderer.invoke(SETTINGS_CH.previewEmote, ref),
  importEmote: (file) => ipcRenderer.invoke(SETTINGS_CH.emoteImport, file),
  removeEmote: (id) => ipcRenderer.invoke(SETTINGS_CH.emoteRemove, id),
  setEmoteSound: (id, sound) => ipcRenderer.invoke(SETTINGS_CH.emoteSound, id, sound),
  setEmoteFx: (id, fx) => ipcRenderer.invoke(SETTINGS_CH.emoteFx, id, fx),
  setEmoteLeagueSound: (id, ref) => ipcRenderer.invoke(SETTINGS_CH.emoteLeagueSound, id, ref),
  getAbout: () => ipcRenderer.invoke(SETTINGS_CH.about),
  openSettingsFolder: () => ipcRenderer.invoke(SETTINGS_CH.openFolder),
  openProjectPage: () => ipcRenderer.invoke(SETTINGS_CH.openProject),
  retryHelper: () => ipcRenderer.invoke(SETTINGS_CH.retryHelper),
  setCapturing: (on) => ipcRenderer.invoke(SETTINGS_CH.capture, on),
  captureForegroundApp: () => ipcRenderer.invoke(SETTINGS_CH.captureApp),
  getAppList: () => ipcRenderer.invoke(SETTINGS_CH.appList),
  openAccessibility: () => ipcRenderer.invoke(SETTINGS_CH.openAccessibility),
  linuxSetup: () => ipcRenderer.invoke(SETTINGS_CH.linuxSetup),
  getRoom: () => ipcRenderer.invoke(SETTINGS_CH.roomGet),
  onRoom: (cb) => subscribe(SETTINGS_CH.roomChanged, cb),
  createRoom: () => ipcRenderer.invoke(SETTINGS_CH.roomCreate),
  joinRoom: (text) => ipcRenderer.invoke(SETTINGS_CH.roomJoin, text),
  editSavedRoom: (edit) => ipcRenderer.invoke(SETTINGS_CH.roomSavedEdit, edit),
  leaveRoom: () => ipcRenderer.invoke(SETTINGS_CH.roomLeave),
  muteMember: (peer, on) => ipcRenderer.invoke(SETTINGS_CH.roomMute, peer, on),
  clipboardRoomCode: () => ipcRenderer.invoke(SETTINGS_CH.roomClipboard),
  copyRoomCode: () => ipcRenderer.invoke(SETTINGS_CH.roomCopy),
  retryInternet: () => ipcRenderer.invoke(SETTINGS_CH.roomRetryInternet),
  onShowSection: (cb) => subscribe(SETTINGS_CH.showSection, cb),
  getUpdate: () => ipcRenderer.invoke(SETTINGS_CH.updateGet),
  onUpdate: (cb) => subscribe(SETTINGS_CH.updateState, cb),
  checkForUpdates: () => ipcRenderer.invoke(SETTINGS_CH.updateCheck),
  startUpdate: () => ipcRenderer.invoke(SETTINGS_CH.updateStart),
  openReleasePage: () => ipcRenderer.invoke(SETTINGS_CH.updateOpenRelease),
  setTeammateKey: (profileId, key) => ipcRenderer.invoke(SETTINGS_CH.teammateSetKey, profileId, key),
  hasTeammateKey: (profileId) => ipcRenderer.invoke(SETTINGS_CH.teammateHasKey, profileId),
  checkTeammateKey: (profileId) => ipcRenderer.invoke(SETTINGS_CH.teammateCheckKey, profileId),
  checkTeammateAgent: (profileId) => ipcRenderer.invoke(SETTINGS_CH.teammateCheckAgent, profileId),
  pickTeammateFolder: () => ipcRenderer.invoke(SETTINGS_CH.teammatePickFolder),
  getTeammateAgentSnippet: (profileId) => ipcRenderer.invoke(SETTINGS_CH.teammateAgentSnippet, profileId),
  getTeammateConnectSnippet: (appId) => ipcRenderer.invoke(SETTINGS_CH.teammateConnectSnippet, appId),
  getTeammateRecentApps: () => ipcRenderer.invoke(SETTINGS_CH.teammateRecentApps),
  getTeammateEditors: () => ipcRenderer.invoke(SETTINGS_CH.teammateEditors),
  setTeammateInstructions: (text) => ipcRenderer.invoke(SETTINGS_CH.teammateSetInstructions, text),
  getTeammateInstructions: () => ipcRenderer.invoke(SETTINGS_CH.teammateInstructions),
  getTeammateUsage: () => ipcRenderer.invoke(SETTINGS_CH.teammateUsage),
  teammateHistory: (op) => ipcRenderer.invoke(SETTINGS_CH.teammateHistory, op),
  getTeammateStatus: () => ipcRenderer.invoke(SETTINGS_CH.teammateStatus),
  openScreenRecording: () => ipcRenderer.invoke(SETTINGS_CH.teammateOpenScreen),
};

contextBridge.exposeInMainWorld('settingsApi', api);
