import type { Account } from "./model";
import { platformOf, type PlatformId } from "./platforms/list";

export default function AccountMark(props: { platform: PlatformId; small?: boolean }) {
  return <span class="socials-mark" classList={{ small: props.small }} title={platformOf(props.platform)!.label} aria-label={platformOf(props.platform)!.label}>{platformOf(props.platform)!.mark}</span>;
}

export function AccountName(props: { account: Account | undefined }) {
  return (
    <span class="socials-account-name" title={props.account?.name}>
      {props.account ? <><AccountMark platform={props.account.platform} small /><span>{props.account.handle}</span></> : "A removed account"}
    </span>
  );
}
