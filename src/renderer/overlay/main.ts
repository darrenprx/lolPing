import { EMOTE_CATALOG } from '../../shared/emoteCatalog';
import {
  CUSTOM_EMOTE_URL, allEmoteAssetFiles, catalogEmote, customAnimUrl, customHash, customSoundUrl, customStillUrl, emoteSoundUrl,
  isBundledEmote,
  type EmoteArt, type EmoteRef,
} from '../../shared/emotes';
import {
  DEFAULT_CLICK_PING, TICK_SOUND, allSoundNames, allTextureNames, pingById, pingLook, pingsFor, soundUrl, textureUrl, type PingDef,
} from '../../shared/pings';
import { parseMateGlow, type MateMark, type PingTag } from '../../shared/ipc';
import { leagueSoundKey } from '../../shared/leagueSounds';
import type { WheelKind } from '../../shared/protocol';
import { tagColorCss } from '../../shared/roomColors';
import { DEFAULT_SETTINGS, overlaySettings, soundLevel, type OverlaySettings } from '../../shared/settings';
import '../shared/emoteFx.css';
import { EmoteStage } from './emoteStage';
import { GlowStage } from './glowFx';
import { IdleWatch } from './idleWatch';
import { spawnPing } from './pingFx';
import { SoundBank } from './soundBank';
import { showToast } from './toast';
import { TextStage } from './textFx';
import { Wheel } from './wheel';
import { centerIcons, emoteItem, pingItem } from './wheelItems';
import { blockedHint } from './blockedHint';

const pingLayer = document.getElementById('pings') as HTMLElement;
const toastLayer = document.getElementById('toasts') as HTMLElement;
const showBlocked = blockedHint(toastLayer);
const textLayer = document.getElementById('texts') as HTMLElement;
const pingSvg = document.getElementById('wheel') as unknown as SVGSVGElement;

// The emote wheel is a second copy of the ping wheel's svg, and its emotes get a layer of their own above the pings.
const emoteSvg = pingSvg.cloneNode(false) as SVGSVGElement;
emoteSvg.id = 'emoteWheel';
pingSvg.after(emoteSvg);
const emoteLayer = document.createElement('div');
emoteLayer.id = 'emotes';
pingLayer.after(emoteLayer);

const sounds = new SoundBank();
const stage = new EmoteStage(emoteLayer);
const texts = new TextStage(textLayer);
const glows = new GlowStage(pingLayer);
let settings: OverlaySettings = overlaySettings(DEFAULT_SETTINGS);
const [fallbackPing] = pingsFor([DEFAULT_CLICK_PING]);
const volume = (): number => soundLevel(settings);
/** The wheel's pings as this machine draws them. */
const wheelPings = (): PingDef[] => pingsFor(settings.wheel).map((def) => pingLook(def, settings.colourblindPings));

const tick = (): void => {
  if (settings.tickSound) sounds.play(TICK_SOUND, volume() * 0.5);
};
const centers = centerIcons(settings);
// The ask wheel is the ping wheel dressed in the teammate's colour, with each slice's intent label on hover.
const pingWheel = new Wheel(pingSvg, 'PING', centers.ping, tick);
const emoteWheel = new Wheel(emoteSvg, 'EMOTE', centers.emote, tick);

/** This machine's own emotes: the settings know what an imported one looks like, whether it moves and has a sound. */
function localArt(ref: EmoteRef): EmoteArt {
  if (isBundledEmote(ref)) return { kind: 'bundled', slug: ref };
  const custom = settings.customEmotes.find((c) => c.id === ref);
  if (!custom) return { kind: 'placeholder' };
  const hash = customHash(ref);
  const key = custom.leagueSound === undefined ? null : leagueSoundKey(custom.leagueSound);
  const sound = custom.sound ? { sound: customSoundUrl(hash) } : key ? { soundKey: key } : {};
  return { kind: 'custom', url: custom.animated ? customAnimUrl(hash) : customStillUrl(hash), animated: custom.animated, ...sound, fx: custom.fx ?? 0 };
}

/** Our newest ping on this display while "Keep my last ping on screen" is on. */
let keptPing: HTMLElement | null = null;

function dropKeptPing(): void {
  keptPing?.remove();
  keptPing = null;
}

function applySettings(s: OverlaySettings): void {
  settings = s;
  sounds.forget(CUSTOM_EMOTE_URL); // an imported emote's sound may have been replaced: load it again when it next plays
  if (!s.keepLastPing) dropKeptPing();
  pingWheel.setSize(s.wheelSizePx);
  emoteWheel.setSize(s.wheelSizePx);
  texts.setDanmaku({ sizePx: s.danmakuSizePx, speed: s.danmakuSpeed });
  pingWheel.setItems(wheelPings().map(pingItem));
  emoteWheel.setItems(s.emoteWheel.map((ref) => emoteItem(ref, s.customEmotes)));
  const { ping, emote } = centerIcons(s);
  pingWheel.setCenterIcon(ping);
  emoteWheel.setCenterIcon(emote);
}
applySettings(settings);

function ping(def: PingDef, x: number, y: number, tag?: PingTag, keep = false, mate: MateMark = {}): void {
  const { owner, label, thinking, tagOnly } = mate;
  // The teammate's kept receipt goes with mate:clear or mate:fade; it never replaces the user's own kept ping.
  const ours = keep && owner !== 'mate';
  if (ours) dropKeptPing();
  const el = spawnPing(pingLayer, pingLook(def, settings.colourblindPings), x, y, {
    sizePx: settings.pingSizePx, durationS: settings.pingDurationS, tag, keep, owner, label, thinking, tagOnly,
  });
  if (ours) keptPing = el;
  if (!mate.silent) sounds.play(def.sound, volume());
}

/** The ask that is running. A teammate mark stamped with another one is from a cancelled ask: drop it. */
let mateTicket: string | null = null;
const staleMate = (p: { ticket?: string }): boolean => p.ticket !== undefined && mateTicket !== null && p.ticket !== mateTicket;

const mateMarks = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-owner="mate"]')];

function clearMate(): void {
  glows.clear();
  for (const el of mateMarks()) el.remove();
  stage.clear('mate');
}

const MATE_FADE_MS = 600;
function fadeMate(): void {
  const marks = mateMarks();
  for (const el of marks) el.classList.add('mate-fade');
  setTimeout(() => {
    for (const el of marks) el.remove();
    if (mateMarks().length === 0) stage.clear('mate'); // lets go of the faded kept emote; a newer one stays
  }, MATE_FADE_MS);
}

/** Dresses the ping wheel for an ask or puts it back, each time one of them opens. */
function dressWheel(ask: boolean): void {
  pingSvg.classList.toggle('ask', ask);
  const { tag, labels, disabled } = settings.ask;
  pingSvg.style.setProperty('--ask', tagColorCss(tag.color, tag.rgb));
  pingWheel.setItems(wheelPings().map((def) => (ask ? { ...pingItem(def), label: labels[def.id] } : pingItem(def))));
  pingWheel.setDimmed(ask ? disabled : []);
  pingWheel.setCenterLabel(ask ? tag.name : null);
}

function emote(owner: string, art: EmoteArt, x: number, y: number, tag?: PingTag, keep = false, silent = false): void {
  stage.spawn(owner, art, x, y, { sizePx: settings.emoteSizePx, tag, keep });
  if (!settings.emoteSound || silent) return;
  if (art.kind === 'bundled' && catalogEmote(art.slug)?.hasSound) sounds.play(`emote:${art.slug}`, volume());
  if (art.kind === 'custom' && art.sound) void sounds.playUrl(art.sound, volume());
  else if (art.kind === 'custom' && art.soundKey) sounds.play(art.soundKey, volume());
}

const wheelOf = (p: { wheel?: WheelKind }): Wheel => (p.wheel === 'emote' ? emoteWheel : pingWheel);

window.overlay.on('overlay:settings', applySettings);
window.overlay.on('wheel:open', (p) => {
  if (p.wheel !== 'emote') dressWheel(p.wheel === 'ask');
  wheelOf(p).open(p.x, p.y);
});
window.overlay.on('wheel:move', (p) => wheelOf(p).move(p.x, p.y));
window.overlay.on('wheel:release', (p) => {
  const chosen = wheelOf(p).release(p.x, p.y);
  if (p.managed) return; // main admits the marker before drawing it, including cooldowns
  if (!chosen) return;
  if (p.wheel === 'emote') {
    emote('self', localArt(chosen.key), chosen.x, chosen.y);
    window.overlay.reportEmote(chosen.key, chosen.x, chosen.y);
  } else if (p.wheel === 'ask') {
    // The main process reports the ask itself; this ping is only ours to see, so it is never reported to a room.
    const def = pingById(chosen.key);
    if (def && !settings.ask.disabled.includes(def.id)) ping(def, chosen.x, chosen.y);
  } else {
    const def = pingById(chosen.key) ?? fallbackPing;
    ping(def, chosen.x, chosen.y, undefined, settings.keepLastPing);
    window.overlay.reportPing(def.id, chosen.x, chosen.y);
  }
});
window.overlay.on('wheel:cancel', () => {
  pingWheel.cancel();
  emoteWheel.cancel();
});
window.overlay.on('ping:spawn', (p) => {
  if (p.owner === 'mate' && staleMate(p)) return;
  ping(pingById(p.id) ?? fallbackPing, p.x, p.y, p.tag, p.keep === true, p);
});
window.overlay.on('ping:unkeep', dropKeptPing);
window.overlay.on('emote:spawn', (p) => {
  if (p.owner === 'mate' && staleMate(p)) return;
  emote(p.owner, p.art, p.x, p.y, p.tag, p.keep === true, p.silent === true);
});
window.overlay.on('emote:clear', (p) => stage.clear(p.owner));
window.overlay.on('toast:show', (t) => showToast(toastLayer, t.title, t.body));
window.overlay.on('marker:blocked', (t) => showBlocked(t.text));
window.overlay.on('text:spawn', (t) => texts.spawn(t));
window.overlay.on('mate:clear', clearMate);
window.overlay.on('mate:fade', fadeMate);
window.overlay.on('mate:ticket', (t) => {
  if (t.id !== mateTicket) glows.clear(); // glows still waiting belong to the ask before
  mateTicket = t.id;
});
window.overlay.on('mate:said', () => {
  for (const el of document.querySelectorAll('[data-owner="mate"] .tag.dots')) el.classList.remove('dots');
});
window.overlay.on('mate:glow', (raw) => {
  const g = parseMateGlow(raw);
  if (g && !staleMate(g)) glows.spawn(g);
});

// Every ping, emote, line, glow and toast lives in one of these layers, and the wheels are drawn while open.
const layers = [pingLayer, emoteLayer, textLayer, toastLayer];
const idle = new IdleWatch(
  () => !pingWheel.isOpen && !emoteWheel.isOpen && layers.every((l) => l.childElementCount === 0),
  (v) => window.overlay.reportIdle(v),
);
// While the helper wants the pointer (Linux evdev), main lets this window take mouse events: say where it is, once a frame.
let pointerAt: { x: number; y: number } | null = null;
const sendPointer = (e: PointerEvent): void => {
  const first = pointerAt === null;
  pointerAt = { x: e.clientX, y: e.clientY };
  if (!first) return;
  requestAnimationFrame(() => {
    if (pointerAt) window.overlay.reportPointer(pointerAt.x, pointerAt.y);
    pointerAt = null;
  });
};
document.addEventListener('pointermove', sendPointer);
document.documentElement.addEventListener('pointerenter', sendPointer);

const changes = new MutationObserver(() => idle.check());
for (const l of layers) changes.observe(l, { childList: true });
for (const svg of [pingSvg, emoteSvg]) changes.observe(svg, { attributes: true, attributeFilter: ['class'] });
idle.check();

/** Resolves with `label` when the image at `url` doesn't load. */
const probe = (url: string, label: string): Promise<string | null> =>
  new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(null);
    img.onerror = () => resolve(label);
    img.src = url;
  });

/** Like probe for a file that is too big to load just to check it: the emote animations come to about 50 MB. */
async function probeHead(url: string, label: string): Promise<string | null> {
  try {
    const res = await fetch(url);
    void res.body?.cancel(); // the headers are enough
    return res.ok ? null : label;
  } catch {
    return label;
  }
}

function checkImages(): Promise<string[]> {
  const pings = allTextureNames().map((name) => probe(textureUrl(name), `textures/${name}.png`));
  const emotes = allEmoteAssetFiles()
    .filter((file) => !file.endsWith('.ogg'))
    .map((file) => probeHead(`../${file}`, file));
  return Promise.all([...pings, ...emotes]).then((r) => r.filter((x): x is string => x !== null));
}

const soundEntries = [
  ...allSoundNames().map((name) => ({ key: name, url: soundUrl(name) })),
  ...EMOTE_CATALOG.filter((e) => e.hasSound).map((e) => ({ key: `emote:${e.slug}`, url: emoteSoundUrl(e.slug) })),
];
// About lists a missing file by its place in assets/ ("sounds/x.wav", "emotes/y.ogg"), not by the URL this page used.
const assetName = (url: string): string => url.replace(/^(?:\.{1,2}\/)+/, '');

// The same startup warm the sounds and sheets get: without it, the first ornamented emote pays for the glow
// sprites' decode and shader compile mid-gesture.

void Promise.all([sounds.load(soundEntries), checkImages()]).then(([missingSounds, missingImages]) => {
  const missing = [...missingSounds.map(assetName), ...missingImages];
  if (missing.length > 0) window.overlay.reportMissingAssets(missing);
});
