import { createSignal, For, onSettled, Show } from "solid-js";

export type ModeOption = {
  id: string;
  name: string;
  colour: string;
};

export type ModeMenuProps = {
  /** Every dataset (mode) that can be shown, in display order. */
  modes: ModeOption[];
  /** Ids of modes currently hidden. */
  hidden: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onShowAll: () => void;
  onHideAll: () => void;
};

/** Layers button + popover listing each transport mode with a visibility checkbox. */
export default function ModeMenu(props: ModeMenuProps) {
  let root!: HTMLDivElement;
  const [open, setOpen] = createSignal(false);

  const visibleCount = () => props.modes.filter((mode) => !props.hidden.has(mode.id)).length;
  const filtered = () => props.modes.length > 0 && visibleCount() < props.modes.length;

  onSettled(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (open() && !root.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && open()) {
        setOpen(false);
        root.querySelector<HTMLButtonElement>(".mode-menu-toggle")?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  });

  return (
    <div ref={root} class="mode-menu">
      <button
        type="button"
        class={["glass", "mode-menu-toggle", { active: open(), filtered: filtered() }]}
        aria-haspopup="dialog"
        aria-expanded={open() ? "true" : "false"}
        aria-label={
          filtered()
            ? "Layers, " + visibleCount() + " of " + props.modes.length + " shown"
            : "Layers"
        }
        title="Show or hide transport modes"
        onClick={() => setOpen(!open())}
      >
        <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3.5 3 8l9 4.5L21 8z" />
          <path d="m3 12.5 9 4.5 9-4.5" />
          <path d="m3 16.5 9 4.5 9-4.5" />
        </svg>
        <Show when={filtered()}>
          <span class="mode-menu-badge" aria-hidden="true">
            {visibleCount()}/{props.modes.length}
          </span>
        </Show>
      </button>
      <Show when={open()}>
        <div class="glass mode-menu-popover" role="dialog" aria-label="Visible layers">
          <div class="mode-menu-header">
            <span class="mode-menu-title">Layers</span>
            <span class="mode-menu-count">
              {visibleCount()} of {props.modes.length} shown
            </span>
          </div>
          <Show
            when={props.modes.length > 0}
            fallback={<div class="mode-menu-empty">Loading modes…</div>}
          >
            <div class="mode-menu-list">
              <For each={props.modes}>
                {(mode) => {
                  const visible = () => !props.hidden.has(mode.id);
                  return (
                    <label class={["mode-menu-item", { off: !visible() }]}>
                      <input
                        type="checkbox"
                        class="mode-menu-checkbox"
                        checked={visible()}
                        onChange={() => props.onToggle(mode.id)}
                      />
                      <span
                        class="mode-menu-swatch"
                        style={{ background: mode.colour, color: mode.colour }}
                        aria-hidden="true"
                      />
                      <span class="mode-menu-name">{mode.name}</span>
                    </label>
                  );
                }}
              </For>
            </div>
            <div class="mode-menu-footer">
              <button
                type="button"
                class="text-button"
                disabled={visibleCount() === props.modes.length}
                onClick={() => props.onShowAll()}
              >
                Show all
              </button>
              <button
                type="button"
                class="text-button"
                disabled={visibleCount() === 0}
                onClick={() => props.onHideAll()}
              >
                Hide all
              </button>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
}
