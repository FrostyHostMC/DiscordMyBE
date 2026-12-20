import { useMemo } from 'react';
import { KEY_TRIGGERS, type KeyAbility } from '@/utils/palladiumPowerPort';

interface Props {
  abilities: KeyAbility[];
  /** Chosen trigger per ability id; an ability without an entry uses its default. */
  mappings: Record<string, string>;
  onChange: (id: string, trigger: string) => void;
  onReset: () => void;
  accent: string;
}

const MODE_TEXT: Record<KeyAbility['mode'], string> = {
  press: 'fires once per press',
  toggle: 'press to switch on / off',
  hold: 'active while held',
  timed: 'runs for a set time, then cools down',
};

/**
 * Key mapping for key-driven mod abilities. Java mods bind abilities to keys; Bedrock scripts can
 * only observe a few inputs, so every detected ability is listed with plain text beside it and a
 * choice of Bedrock input. Detection is generic (it reads the mod's own data), nothing is per mod.
 */
export function KeyMappingPanel({ abilities, mappings, onChange, onReset, accent }: Props) {
  const groups = useMemo(() => {
    const byPower = new Map<string, KeyAbility[]>();
    for (const ability of abilities) byPower.set(ability.powerId, [...(byPower.get(ability.powerId) ?? []), ability]);
    return [...byPower.entries()];
  }, [abilities]);

  const triggerOf = (a: KeyAbility) => mappings[a.id] ?? a.defaultTrigger;
  const clash = (a: KeyAbility): string | null => {
    const trigger = triggerOf(a);
    if (trigger === 'none' || trigger === 'chat') return null;
    const other = abilities.find((b) => b.id !== a.id && b.powerId === a.powerId && triggerOf(b) === trigger);
    return other ? other.label.split(' — ')[0] : null;
  };

  if (abilities.length === 0) return null;
  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-3.5 sm:p-5" aria-label="Key mappings">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-100">Key mappings</h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            This mod binds {abilities.length} abilit{abilities.length === 1 ? 'y' : 'ies'} to keys. Bedrock cannot bind custom keys, so pick which
            action triggers each one. Defaults are already filled in, and the player is told the mapping in chat when a power switches on.
          </p>
        </div>
        <button type="button" onClick={onReset} className="min-h-[40px] shrink-0 rounded-lg border border-slate-700 px-3 text-xs text-slate-300" style={{ borderColor: accent }}>
          Reset
        </button>
      </div>
      <div className="mt-3 flex flex-col gap-3">
        {groups.map(([powerId, list]) => (
          <div key={powerId} className="rounded-xl border border-slate-800 bg-slate-950/40 p-2.5">
            <p className="px-1 pb-1 text-[11px] font-medium uppercase tracking-wide text-slate-500">{powerId}</p>
            <div className="flex flex-col divide-y divide-slate-800">
              {list.map((a) => {
                const conflict = clash(a);
                return (
                  <label key={a.id} className="flex flex-col gap-1.5 px-1 py-2 sm:flex-row sm:items-center sm:justify-between">
                    <span className="min-w-0 text-xs text-slate-200">
                      <span className="block truncate font-medium">{a.label.split(' — ')[0]}</span>
                      <span className="block text-[11px] text-slate-500">
                        Java: {a.javaKey}, {MODE_TEXT[a.mode]}
                      </span>
                      {conflict && <span className="block text-[11px] text-amber-400">Same input as “{conflict}” in this power</span>}
                    </span>
                    <select
                      value={triggerOf(a)}
                      onChange={(event) => onChange(a.id, event.target.value)}
                      className="min-h-[44px] rounded-lg border border-slate-700 bg-slate-900 px-2 text-xs text-slate-100 sm:w-64"
                    >
                      {KEY_TRIGGERS.map((t) => (
                        <option key={t.id} value={t.id}>{t.label}</option>
                      ))}
                    </select>
                  </label>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
