import { EMOTE_DURATION_S, emoteAnimUrl, emoteIconUrl, type EmoteArt } from '../../shared/emotes';
import type { PingTag } from '../../shared/ipc';
import { tagColorCss } from '../../shared/roomColors';
import { bubble, emoteFxImage, envelope } from '../shared/emoteFx';
import { EmoteBlobCache } from './emoteBlobCache';

export interface EmoteOptions {
  /** How wide the emote's art appears. */
  sizePx: number;
  /** A room member's name under the emote. */
  tag?: PingTag;
  /** Stays on screen until `clear`, as a still once its animation has played (the teammate's, until it fades). */
  keep?: boolean;
}

/** A kept emote's envelope never reaches its goodbye: this is longer than anyone leaves lolPing running. */
const KEPT_DUR_S = 86_400;

interface Live {
  root: HTMLElement;
  timer: ReturnType<typeof setTimeout>;
  /** The object URL of a bundled emote's image, once its Blob has arrived. */
  url: string | null;
  gone: boolean;
  /** A custom emote's image and the URL it shows now, for `swap`. */
  custom?: { img: HTMLImageElement; src: string; fallBackTo: (url: string) => void };
  /** A kept bundled emote's change from its animation to its still, once the animation is over. */
  settle?: () => void;
}

const div = (cls: string): HTMLDivElement => {
  const d = document.createElement('div');
  d.className = cls;
  return d;
};

function image(cls = ''): HTMLImageElement {
  const el = document.createElement('img');
  if (cls) el.className = cls;
  el.alt = '';
  el.draggable = false;
  return el;
}

/** The emotes on this overlay: at most one per owner ('self', 'preview' or a room member's id), each gone after EMOTE_DURATION_S. */
export class EmoteStage {
  private readonly live = new Map<string, Live>();
  private readonly blobs: EmoteBlobCache;

  constructor(private readonly layer: HTMLElement, fetchBlob: (url: string) => Promise<Blob> = fetchImage) {
    this.blobs = new EmoteBlobCache(fetchBlob);
  }

  /** Shows `art` centred on (x, y), replacing the owner's emote if it has one on screen. */
  spawn(owner: string, art: EmoteArt, x: number, y: number, opts: EmoteOptions): void {
    this.clear(owner);
    const root = div('emote');
    if (owner === 'mate') root.dataset.owner = owner; // 'mate:fade' finds the teammate's marks by it, pings and emotes alike
    root.style.left = `${x}px`;
    root.style.top = `${y}px`;
    root.style.setProperty('--size', `${opts.sizePx}px`);
    root.style.setProperty('--dur', `${opts.keep ? KEPT_DUR_S : EMOTE_DURATION_S}s`);
    const live: Live = {
      root, url: null, gone: false,
      timer: setTimeout(() => (opts.keep ? live.settle?.() : this.end(owner, live)), EMOTE_DURATION_S * 1000 + 150),
    };
    this.live.set(owner, live);

    if (art.kind === 'bundled') this.showBundled(live, art.slug, opts.keep === true);
    else if (art.kind === 'custom') {
      const { fx, img, fallBackTo } = emoteFxImage(art.fx, art.url, typeof art.still === 'string' ? art.still : undefined);
      live.custom = { img, src: art.url, fallBackTo };
      root.append(fx);
    }
    else root.append(envelope(bubble(), 0));

    if (opts.tag) {
      const tag = div('tag');
      tag.textContent = opts.tag.name; // never HTML: the name comes from another machine
      tag.style.setProperty('--tag', tagColorCss(opts.tag.color, opts.tag.rgb));
      root.append(tag);
    }
    this.layer.append(root);
  }

  /**
   * A friend's animation has arrived: if the owner's emote is a custom image still showing `from`, it shows `to` from the
   * first frame. Its place, effect, tag and timer stay.
   */
  swap(owner: string, from: string, to: string): void {
    const c = this.live.get(owner)?.custom;
    if (!c || c.src !== from) return;
    c.src = to;
    c.fallBackTo(from); // an original that was evicted or fails to decode leaves the still that was showing
    c.img.src = to;
  }

  /** Removes the owner's emote at once, if it has one. */
  clear(owner: string): void {
    const live = this.live.get(owner);
    if (live) this.end(owner, live);
  }

  /**
   * The baked animation plays once from frame 0, but Chromium gives images with the same URL one shared clock, so each
   * spawn gets its own object URL. Evicting a cached Blob leaves those live URLs intact until their emotes end.
   */
  private showBundled(live: Live, slug: string, keep: boolean): void {
    const img = image('sheet');
    live.root.append(img);
    // A missing file (the asset check lists it in About) or one that arrives but can't be decoded: the placeholder plays
    // instead, for the emote's usual time. It replaces the sheet once, and not at all after the emote is gone.
    let swapped = false;
    const placeholder = (): void => {
      if (swapped || live.gone) return;
      swapped = true;
      img.replaceWith(envelope(bubble(), 0));
    };
    img.addEventListener('error', placeholder, { once: true });
    // The baked animations play once and all but one (poro_snax) end on an empty frame, so a kept emote holds its
    // wheel icon after the animation instead.
    if (keep) {
      live.settle = () => {
        if (swapped || live.gone) return;
        swapped = true;
        img.className = 'still';
        img.src = emoteIconUrl(slug);
      };
    }
    this.blobs.get(emoteAnimUrl(slug)).then(
      (blob) => {
        if (live.gone || swapped) return; // a late blob must not bring the animation back over the still
        live.url = URL.createObjectURL(blob);
        img.src = live.url;
      },
      placeholder,
    );
  }

  private end(owner: string, live: Live): void {
    if (live.gone) return;
    live.gone = true;
    clearTimeout(live.timer);
    live.root.remove();
    if (live.url) URL.revokeObjectURL(live.url);
    if (this.live.get(owner) === live) this.live.delete(owner);
  }
}

async function fetchImage(url: string): Promise<Blob> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(String(res.status));
  return res.blob();
}
