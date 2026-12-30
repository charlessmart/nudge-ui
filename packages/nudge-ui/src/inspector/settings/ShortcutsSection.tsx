import type { ReactElement } from "react";
import { INSPECTION_SHORTCUTS } from "../canvas/keyboardShortcuts.ts";
import { SKETCH_TOOL_SHORTCUTS } from "../canvas/sketch/sketchShortcuts.ts";
import { getPlatformModifierKey, isMacPlatform } from "../shell/shortcuts.ts";

interface Shortcut {
  readonly action: string;
  /** Pressed together. A word that is not a key, such as "click", is written as it is. */
  readonly keys: readonly string[];
}

interface ShortcutGroup {
  readonly title: string;
  readonly shortcuts: readonly Shortcut[];
}

const PLAIN_WORDS = new Set(["Hold", "click", "double-click", "drag", "scroll"]);

function shortcutGroups(): readonly ShortcutGroup[] {
  const mac = isMacPlatform();
  const mod = getPlatformModifierKey();
  const shift = mac ? "⇧" : "Shift";
  const alt = mac ? "⌥" : "Alt";
  const remove = mac ? "⌫" : "Del";
  return [
    {
      title: "Tools",
      shortcuts: [
        { action: "Select", keys: ["V"] },
        { action: "Comment", keys: ["C"] },
        { action: "Pencil", keys: ["P"] },
        { action: "Inspection", keys: [INSPECTION_SHORTCUTS.tool.label] },
        { action: "Show outlines", keys: [INSPECTION_SHORTCUTS.outlines.label] },
        { action: "Explode on click", keys: [INSPECTION_SHORTCUTS.explode.label] },
        { action: "Use app normally", keys: ["Hold", "A"] },
      ],
    },
    {
      title: "Selection",
      shortcuts: [
        { action: "Select the innermost element", keys: [mod, "click"] },
        { action: "Select several elements", keys: [shift, "click"] },
        { action: "Edit text", keys: ["double-click"] },
        { action: "Measure distances", keys: ["Hold", alt] },
        { action: "Move among its siblings", keys: ["↑", "↓", "←", "→"] },
        { action: "Add flex", keys: [shift, "A"] },
        { action: "Delete element or frame", keys: [remove] },
        { action: "Deselect", keys: ["Esc"] },
      ],
    },
    {
      title: "Editing",
      shortcuts: [
        { action: "Undo", keys: [mod, "Z"] },
        { action: "Redo", keys: [shift, mod, "Z"] },
        { action: "Change a number in a field", keys: ["↑", "↓"] },
        { action: "Change it in bigger steps", keys: [shift, "↑", "↓"] },
        { action: "Show the original", keys: ["Hold", "\\"] },
        { action: "Copy prompt", keys: [shift, "S"] },
      ],
    },
    {
      title: "View",
      shortcuts: [
        { action: "Duplicate a frame", keys: [alt, "drag"] },
        { action: "Pan", keys: ["Hold", "Space", "drag"] },
        { action: "Zoom in", keys: [mod, "+"] },
        { action: "Zoom out", keys: [mod, "−"] },
        { action: "Zoom at the pointer", keys: [mod, "scroll"] },
        { action: "Show or hide the inspector", keys: [mod, "\\"] },
      ],
    },
    {
      title: "While using the pencil",
      shortcuts: [
        { action: "Pen", keys: [SKETCH_TOOL_SHORTCUTS.pen] },
        { action: "Eraser", keys: [SKETCH_TOOL_SHORTCUTS.eraser] },
        { action: "Rectangle", keys: [SKETCH_TOOL_SHORTCUTS.rectangle] },
        { action: "Ellipse", keys: [SKETCH_TOOL_SHORTCUTS.ellipse] },
        { action: "Arrow", keys: [SKETCH_TOOL_SHORTCUTS.arrow] },
        { action: "Text", keys: [SKETCH_TOOL_SHORTCUTS.text] },
      ],
    },
  ];
}

export function ShortcutsSection(): ReactElement {
  return (
    <section className="settings__section" data-test="settings-shortcuts" data-settings-section="shortcuts">
      <h2 className="settings__section-title">Keyboard shortcuts</h2>
      {shortcutGroups().map((group) => (
        <div key={group.title} className="settings__shortcut-group">
          <h3 className="settings__shortcut-title">{group.title}</h3>
          <dl className="settings__shortcuts">
            {group.shortcuts.map(({ action, keys }) => (
              <div key={action} className="settings__shortcut">
                <dt>{action}</dt>
                <dd>
                  {keys.map((key) => PLAIN_WORDS.has(key)
                    ? <span key={key}>{key}</span>
                    : <kbd key={key} className="settings__key">{key}</kbd>)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </section>
  );
}
