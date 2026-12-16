import { strings, type Lang } from '../i18n';
import type { PingId } from '../pings';
import type { IntentOverride, TeammateSettings } from './settings';

export type IntentKind = 'answer' | 'continue' | 'guide' | 'act' | 'grab' | 'words' | 'save';

export interface IntentDef {
  id: PingId;
  kind: IntentKind;
  /** Uses the deep profile when one is set. */
  deep: boolean;
  /** Opens the card as the first thing shown. */
  autoCard: boolean;
  /** Off: the ask wheel dims the slice (on the ping key it stays a plain ping) until the user switches it on. */
  defaultOn: boolean;
}

type Extra = Partial<Pick<IntentDef, 'deep' | 'autoCard' | 'defaultOn'>>;
const def = (id: PingId, kind: IntentKind, extra: Extra = {}): IntentDef =>
  ({ id, kind, deep: false, autoCard: false, defaultOn: true, ...extra });

export const INTENTS: Readonly<Record<PingId, IntentDef>> = {
  missing: def('missing', 'answer'),
  push: def('push', 'continue'),
  danger: def('danger', 'answer'),
  assist: def('assist', 'guide'),
  omw: def('omw', 'act'),
  needvision: def('needvision', 'answer'),
  allin: def('allin', 'answer', { deep: true, autoCard: true }),
  enemyvision: def('enemyvision', 'grab'),
  generic: def('generic', 'words'),
  visioncleared: def('visioncleared', 'act'),
  missingflip: def('missingflip', 'answer', { autoCard: true }),
  bait: def('bait', 'save'),
  // Asked for as a ping, not an ask (#46): its ask is for users who switch it on, and may write their own.
  caution: def('caution', 'answer', { defaultOn: false }),
};

/** A user override wins; an empty override string means "use the default". */
export function intentFor(
  s: TeammateSettings,
  id: PingId,
  lang: Lang,
): { def: IntentDef; enabled: boolean; label: string; instruction: string; custom: string } {
  const o = s.intents[id];
  const text = strings(lang).teammate.intent[id];
  return {
    def: INTENTS[id],
    enabled: o?.enabled ?? INTENTS[id].defaultOn,
    label: o?.label || text.label,
    instruction: o?.instruction || text.instruction,
    /** The user's own instruction; '' when they kept the default. */
    custom: o?.instruction ?? '',
  };
}

/**
 * The override to store after an edit in Settings: `next` over `prev`, keeping the switch only where it differs from
 * the intent's default and only the label and instruction that aren't empty. Null when nothing is left.
 */
export function intentOverride(id: PingId, prev: IntentOverride | undefined, next: IntentOverride): IntentOverride | null {
  const merged = { ...prev, ...next };
  const o: IntentOverride = {};
  if (merged.enabled !== undefined && merged.enabled !== INTENTS[id].defaultOn) o.enabled = merged.enabled;
  if (merged.label) o.label = merged.label;
  if (merged.instruction) o.instruction = merged.instruction;
  return Object.keys(o).length > 0 ? o : null;
}
