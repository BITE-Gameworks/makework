import { Index, Show, createSignal } from "solid-js";
import { Icon } from "../../../theme/icons";
import Select from "../../../ui/Select";
import { exportFormats, exportScales, isAnimated, type ExportFormat, type ExportSetting } from "./export";

// The setting the add button makes: the next size up, in the last format.
export function nextExport(list: ExportSetting[]): ExportSetting {
  const last = list.at(-1);
  const scale = last ? exportScales.find((v) => v > last.scale) ?? last.scale : 1;
  return { scale, format: last?.format ?? "png", suffix: "" };
}

// One row per file to make: size, format, name suffix and remove.
// `formats`: the choices, the still image formats unless given. With `onSave`, each row can be saved as a file in the
// channel (again, after changes) and that file deleted. `animations`: what a GIF or APNG row can play (a design rig's).
export function ExportRows(props: {
  list: ExportSetting[]; disabled?: boolean; formats?: { value: ExportFormat; label: string }[]; animations?: { value: string; label: string }[];
  onChange: (list: ExportSetting[], label: string) => void;
  onSave?: (index: number) => Promise<unknown>; onDeleteFile?: (index: number) => void;
}) {
  return (
    <Index each={props.list}>
      {(x, i) => {
        const edit = (part: Partial<ExportSetting>, label: string) =>
          props.onChange(props.list.map((e, j) => (j === i ? { ...e, ...part } : e)), label);
        return (
          <div class="canvas-export">
            <Select label="Size" value={x().scale} disabled={props.disabled}
              options={exportScales.map((v) => ({ value: v, label: `${v}x` }))} onChange={(scale) => edit({ scale }, "Export size")} />
            <Select<ExportFormat> label="Format" value={x().format} disabled={props.disabled}
              options={props.formats ?? exportFormats} onChange={(format) => edit({ format }, "Export format")} />
            <Show when={isAnimated(x().format) && props.animations?.length ? props.animations : undefined}>
              {(animations) => (
                <Select<string> label="Animation" value={x().animation ?? animations()[0].value} disabled={props.disabled}
                  options={animations()} onChange={(animation) => edit({ animation }, "Export animation")} />
              )}
            </Show>
            <input class="canvas-export-suffix" aria-label="Name suffix" placeholder="Suffix" value={x().suffix}
              disabled={props.disabled} onChange={(e) => edit({ suffix: e.currentTarget.value.trim() }, "Export suffix")}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
            <Show when={props.onSave}>
              {(save) => <SaveButton saved={!!x().file} disabled={props.disabled} onSave={() => save()(i)} />}
            </Show>
            <button class="icon-button" title="Remove export" aria-label="Remove export" disabled={props.disabled}
              onClick={() => props.onChange(props.list.filter((_, j) => j !== i), "Remove export")}>
              <Icon name="remove" />
            </button>
            <Show when={x().file}>
              {(file) => (
                <div class="canvas-export-file mw-fade-in">
                  <Icon name="file" size={14} />
                  <span class="canvas-export-file-name" title={file().name}>{file().name}</span>
                  <Show when={props.onDeleteFile}>
                    {(remove) => (
                      <button class="icon-button" title="Delete the saved file" aria-label="Delete the saved file" disabled={props.disabled}
                        onClick={() => remove()(i)}>
                        <Icon name="delete" />
                      </button>
                    )}
                  </Show>
                </div>
              )}
            </Show>
          </div>
        );
      }}
    </Index>
  );
}

function SaveButton(props: { saved: boolean; disabled?: boolean; onSave: () => Promise<unknown> }) {
  const [saving, setSaving] = createSignal(false);
  const label = () => (saving() ? "Saving..." : props.saved ? "Save the file again" : "Save as a file in the channel");
  return (
    <button class="icon-button" title={label()} aria-label={label()} disabled={props.disabled || saving()}
      onClick={async () => {
        setSaving(true);
        try {
          await props.onSave();
        } finally {
          setSaving(false);
        }
      }}>
      <Show when={saving()} fallback={<Icon name="file" />}><span class="mw-spinner" /></Show>
    </button>
  );
}

export function ExportButton(props: { label: string; show: boolean; icon?: string; title?: string; onExport: () => Promise<unknown> }) {
  const [exporting, setExporting] = createSignal(false);
  return (
    <Show when={props.show}>
      <button class="mw-button mw-box canvas-export-button" title={props.title} disabled={exporting()}
        onClick={async () => {
          setExporting(true);
          try {
            await props.onExport();
          } finally {
            setExporting(false);
          }
        }}>
        <Icon name={props.icon ?? "download"} /> {exporting() ? "Exporting..." : props.label}
      </button>
    </Show>
  );
}
