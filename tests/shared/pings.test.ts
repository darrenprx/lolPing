import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALL_PINGS, DEFAULT_WHEEL, DEFAULT_WHEEL_PINGS, FALLBACK_TEXTURE, LOGO_TEXTURE, allSoundNames, allTextureNames, pingById,
  pingLook, soundUrl, textureUrl, type PingDef,
} from '../../src/shared/pings';

const assets = resolve(__dirname, '../../assets');

describe('ping table', () => {
  it('lays out the default wheel top then clockwise', () => {
    expect(DEFAULT_WHEEL).toEqual(['danger', 'push', 'omw', 'allin', 'assist', 'needvision', 'missing', 'enemyvision']);
    expect(DEFAULT_WHEEL_PINGS.map((p) => p.id)).toEqual(DEFAULT_WHEEL);
  });

  it('offers the generic, Bait, Vision Cleared, upside-down Missing and Caution pings beyond the default wheel', () => {
    expect(ALL_PINGS.map((p) => p.id)).toEqual([...DEFAULT_WHEEL, 'generic', 'bait', 'visioncleared', 'missingflip', 'caution']);
  });

  it("draws Caution with League's \"!\" made gold, or lemon in colourblind colours, and plays its Get Back sound", () => {
    expect(pingById('caution')).toMatchObject({
      icon: 'caution_mark', art: ['caution_mark'], sound: 'GetBack',
      colourblind: { icon: 'caution_mark_cb', art: ['caution_mark_cb'], color: '#ece318' },
    });
  });

  it('draws the upside-down Missing ping with the rotated texture and the Enemy Missing sound', () => {
    expect(pingById('missingflip')).toMatchObject({
      icon: 'enemy_missing_flipped', art: ['enemy_missing_flipped'], sound: pingById('missing')?.sound,
    });
  });

  it('draws On My Way with the upright arrow recoloured to cyan, not the flat ground render', () => {
    expect(pingById('omw')).toMatchObject({ icon: 'omw_cyan', art: ['omw_cyan'] });
  });

  it('uses the in-game sounds for Bait and Vision Cleared', () => {
    expect(pingById('bait')?.sound).toBe('SRP_11');
    expect(pingById('visioncleared')?.sound).toBe('SRP_6');
  });

  it('draws Bait with the same render on the wheel and on screen', () => {
    expect(pingById('bait')).toMatchObject({ icon: 'pingwheel_baitrender', art: ['pingwheel_baitrender'] });
  });

  it('has unique ids', () => {
    expect(new Set(ALL_PINGS.map((p) => p.id)).size).toBe(ALL_PINGS.length);
  });

  it('references only textures that exist', () => {
    for (const name of allTextureNames()) {
      expect(existsSync(resolve(assets, 'textures', `${name}.png`)), name).toBe(true);
    }
  });

  it('references only sounds that exist', () => {
    for (const name of allSoundNames()) {
      expect(existsSync(resolve(assets, 'sounds', `${name}.wav`)), name).toBe(true);
    }
  });

  it('keeps the logo among the textures the build ships, though no ping draws it', () => {
    expect(allTextureNames()).toContain(LOGO_TEXTURE);
  });

  // League's PingUpdate/Need/ icons at 128 px are the colourblind set: lime instead of teal, lemon instead of gold,
  // blue instead of cyan, pink instead of red.
  const NEED_ICONS = ['all_in', 'assist_me', 'caution', 'enemy_missing', 'enemy_vision', 'generic_ping', 'hold_ig',
    'need_vision', 'omw', 'push', 'target', 'vision_cleared'];
  const isColourblind = (name: string): boolean => /_cb/.test(name) || NEED_ICONS.includes(name);

  it('never draws a ping with a colourblind texture while colourblind colours are off', () => {
    for (const name of [...ALL_PINGS.flatMap((p) => [p.icon, ...p.art]), FALLBACK_TEXTURE]) {
      expect(isColourblind(name), name).toBe(false);
    }
  });

  it('draws every ping only with colourblind textures while colourblind colours are on', () => {
    for (const p of ALL_PINGS) {
      const look = pingLook(p, true);
      for (const name of [look.icon, ...look.art]) expect(isColourblind(name), `${p.id}: ${name}`).toBe(true);
      expect(look.color, p.id).not.toBe(p.color);
    }
  });

  it('keeps a ping its id and sound in colourblind colours', () => {
    expect(pingLook(pingById('danger') as PingDef, true)).toMatchObject({
      id: 'danger', sound: 'SRP_12', icon: 'retreat_cb_128x128', art: ['retreat_cb_128x128'],
    });
    expect(pingLook(pingById('danger') as PingDef, false)).toBe(pingById('danger'));
  });

  it('gives All In two clashing halves and every other ping one art image, in both colour sets', () => {
    for (const p of ALL_PINGS) {
      expect(p.art.length).toBe(p.id === 'allin' ? 2 : 1);
      expect(p.colourblind.art.length).toBe(p.id === 'allin' ? 2 : 1);
    }
  });

  it('ships the colourblind textures with the build', () => {
    const shipped = allTextureNames();
    for (const p of ALL_PINGS) for (const name of [p.colourblind.icon, ...p.colourblind.art]) expect(shipped).toContain(name);
  });

  it('looks pings up by id', () => {
    expect(pingById('omw')?.sound).toBe('OnMyWay');
    expect(pingById('nope')).toBeUndefined();
  });

  it('builds page-relative asset URLs', () => {
    expect(textureUrl('omw')).toBe('../textures/omw.png');
    expect(soundUrl('MIA')).toBe('../sounds/MIA.wav');
  });
});
