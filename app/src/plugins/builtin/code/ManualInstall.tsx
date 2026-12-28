// Where to download a language server by hand, for its Import file button.
import type { ManualDownload } from "../../../core/desktopTypes";

export default function ManualInstall(props: { manual: ManualDownload }) {
  return (
    <span>
      Download {props.manual.file} from{" "}
      <a href={props.manual.page} target="_blank" rel="noopener noreferrer">{new URL(props.manual.page).host}</a>
      , then pick it with Import file.
    </span>
  );
}
