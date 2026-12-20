import type { ExtractedZipEntry } from '@/utils/zip';
import { encodePngRgba, type RgbaImage } from '@/utils/pngCodec';
import { HUD_MARK, HUD_SLOTS } from '@/utils/palladiumPowerPort';

/**
 * Ability-bar HUD for ported Palladium-style powers.
 *
 * Bedrock has no Java HUD, but a resource pack can add JSON UI to the in-game screen and a script
 * can send it data through the title string. This follows the pattern a working hand-made port
 * uses: `ui/hud_screen.json` inserts one control into the HUD root, the script writes
 * `<slot data><marker>` with `onScreenDisplay.setTitle`, the vanilla title text is hidden while the
 * marker is present, and string bindings cut the data into fixed-width slots (two characters of icon
 * code, one character of state: 1 active, c cooling down, 0 ready).
 */

const SLOT_PX = 20;

function solid(width: number, height: number, paint: (x: number, y: number) => [number, number, number, number]): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = paint(x, y);
      const i = (y * width + x) * 4;
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
    }
  }
  return { width, height, data };
}

const edge = (x: number, y: number, size: number) => x === 0 || y === 0 || x === size - 1 || y === size - 1;

function slotExpr(index: number, from: number, to: number): string {
  // Characters [3*index + from, 3*index + to) of the title string.
  const head = `('%.${3 * index + to}s' * #hud_title_text_string)`;
  const tail = `('%.${3 * index + from}s' * #hud_title_text_string)`;
  return from === 0 && index === 0 ? head : `(${head} - ${tail})`;
}

function slotControl(index: number): Record<string, unknown> {
  const code = slotExpr(index, 0, 2);
  const state = slotExpr(index, 2, 3);
  const bind = (expr: string) => [
    { binding_name: '#hud_title_text_string', binding_type: 'global' },
    { binding_type: 'view', source_property_name: expr, target_property_name: '#visible' },
  ];
  return {
    [`s${index}`]: {
      type: 'panel',
      size: [SLOT_PX, SLOT_PX],
      bindings: bind(`(not (${code} = '__'))`),
      controls: [
        { bg: { type: 'image', texture: 'textures/jbe_hud/slot', size: [SLOT_PX, SLOT_PX], layer: 1 } },
        {
          icon: {
            type: 'image',
            texture: 'textures/jbe_hud/i/00',
            size: [SLOT_PX - 4, SLOT_PX - 4],
            layer: 2,
            bindings: [
              { binding_name: '#hud_title_text_string', binding_type: 'global' },
              { binding_type: 'view', source_property_name: `('textures/jbe_hud/i/' + ${code})`, target_property_name: '#texture' },
            ],
          },
        },
        { dim: { type: 'image', texture: 'textures/jbe_hud/dim', size: [SLOT_PX, SLOT_PX], layer: 3, bindings: bind(`(not (${state} = '1'))`) } },
        { glow: { type: 'image', texture: 'textures/jbe_hud/glow', size: [SLOT_PX, SLOT_PX], layer: 4, bindings: bind(`(${state} = '1')`) } },
      ],
    },
  };
}

export interface HudBuildResult {
  files: Record<string, string | Uint8Array>;
  note: string;
}

export async function buildPalladiumHudFiles(
  hudIcons: Array<{ code: string; source: string }>,
  entries: ExtractedZipEntry[],
  existingResourceFiles: Record<string, string | Uint8Array>,
): Promise<HudBuildResult> {
  const files: Record<string, string | Uint8Array> = {};
  if (hudIcons.length <= 1 && !hudIcons.some((i) => i.source)) {
    // Only the generic icon exists, so the bar still works with labels-free generic slots.
  }
  const visibleWhenMarked = [
    { binding_name: '#hud_title_text_string', binding_type: 'global' },
    { binding_type: 'view', source_property_name: `(not ((#hud_title_text_string - '${HUD_MARK}') = #hud_title_text_string))`, target_property_name: '#visible' },
  ];

  const slots = Array.from({ length: HUD_SLOTS }, (_, i) => slotControl(i));
  files['ui/jbe_hud.json'] = JSON.stringify({
    namespace: 'jbe_hud',
    bar: {
      type: 'stack_panel',
      orientation: 'horizontal',
      size: ['100%c', SLOT_PX],
      anchor_from: 'bottom_middle',
      anchor_to: 'bottom_middle',
      offset: [0, -52],
      layer: 5,
      bindings: visibleWhenMarked,
      controls: slots,
    },
  }, null, 2);

  // The vanilla title text must not print the data string, so it hides while the marker is present.
  const hudScreenPath = 'ui/hud_screen.json';
  if (existingResourceFiles[hudScreenPath] === undefined) {
    files[hudScreenPath] = JSON.stringify({
      namespace: 'hud',
      root_panel: {
        modifications: [{ array_name: 'controls', operation: 'insert_back', value: [{ 'jbe_hud_bar@jbe_hud.bar': {} }] }],
      },
      hud_title_text: {
        bindings: [
          { binding_name: '#hud_title_text_string', binding_type: 'global' },
          { binding_type: 'view', source_property_name: `((#hud_title_text_string - '${HUD_MARK}') = #hud_title_text_string)`, target_property_name: '#visible' },
        ],
      },
    }, null, 2);
  }

  const defsPath = 'ui/_ui_defs.json';
  let defs: { ui_defs: string[] } = { ui_defs: [] };
  const existingDefs = existingResourceFiles[defsPath];
  if (typeof existingDefs === 'string') {
    try { const parsed = JSON.parse(existingDefs) as { ui_defs?: string[] }; defs = { ui_defs: parsed.ui_defs ?? [] }; } catch { /* rewritten below */ }
  }
  if (!defs.ui_defs.includes('ui/jbe_hud.json')) defs.ui_defs.push('ui/jbe_hud.json');
  files[defsPath] = JSON.stringify(defs, null, 2);

  // Frame, active glow and cooldown shade, drawn here so the bar needs no art from the mod.
  const bg = await encodePngRgba(solid(SLOT_PX, SLOT_PX, (x, y) => (edge(x, y, SLOT_PX) ? [190, 190, 200, 255] : [24, 24, 32, 215])));
  const glow = await encodePngRgba(solid(SLOT_PX, SLOT_PX, (x, y) => (edge(x, y, SLOT_PX) ? [255, 220, 90, 255] : (x === 1 || y === 1 || x === SLOT_PX - 2 || y === SLOT_PX - 2 ? [255, 220, 90, 140] : [255, 220, 90, 26]))));
  const dim = await encodePngRgba(solid(SLOT_PX, SLOT_PX, () => [0, 0, 0, 120]));
  const generic = await encodePngRgba(solid(16, 16, (x, y) => ((x - 7.5) ** 2 + (y - 7.5) ** 2 < 36 ? [170, 130, 255, 255] : [0, 0, 0, 0])));
  if (bg) files['textures/jbe_hud/slot.png'] = bg;
  if (glow) files['textures/jbe_hud/glow.png'] = glow;
  if (dim) files['textures/jbe_hud/dim.png'] = dim;
  if (generic) files['textures/jbe_hud/i/00.png'] = generic;

  const byPath = new Map<string, ExtractedZipEntry>();
  for (const entry of entries) if (!entry.isDirectory) byPath.set(entry.path.replace(/\\/g, '/'), entry);
  let copied = 0;
  for (const icon of hudIcons) {
    if (!icon.source) continue;
    const entry = byPath.get(icon.source);
    if (!entry) continue;
    files[`textures/jbe_hud/i/${icon.code}.png`] = entry.data;
    copied += 1;
  }
  return {
    files,
    note: `[PALLADIUM:HUD] Ability bar HUD written: ${HUD_SLOTS} slot(s), ${copied} ability icon(s) copied from the mod, generic icon for the rest; driven by the title string through ui/hud_screen.json.`,
  };
}
