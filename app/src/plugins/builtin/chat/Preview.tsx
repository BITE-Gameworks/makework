import { openChannel } from "../../../core/navigation";
import { handleOf } from "../../../core/userServer";
import { isBlockedMember } from "../../../dm/friends";
import MessageCard from "../../../messaging/MessageCard";
import { mentionLookup } from "../../../messaging/mentions";
import { userMenu } from "../../../shell/userMenu";
import { Icon } from "../../../theme/icons";
import { openContextMenu } from "../../../ui/contextMenu";
import { live, newest } from "../../overviewKit";
import { solidMount } from "../../solid";
import type { OverviewContext } from "../../types";
import { mentionsMember } from "./mentions";

export const chatPreview = {
  label: "Mentions",
  icon: "messages",
  async items(context: OverviewContext) {
    const { users, workspace, channel } = context;
    const me = users.me();
    if (me === null) return [];
    const mine = users.get(me);
    const openUserMenu = (event: MouseEvent, id: number) => openContextMenu(event, userMenu(workspace.id, id));
    const lookup = mentionLookup({ users, workspace, openUserMenu });
    const messages = live(await context.rows("chat_messages")).filter((m) => {
      const author = Number(m.author_id);
      return author !== me && !isBlockedMember(author) && mentionsMember(workspace.id, String(m.body ?? ""), author, mine);
    });
    return newest(messages).slice(0, 3).map((m) => {
      const author = () => users.get(Number(m.author_id));
      const target = { kind: "message", id: m.id };
      const open = () => openChannel(workspace.id, channel.id, target);
      return {
        title: String(m.body), target,
        mount: solidMount(() => (
          <MessageCard id={m.id} workspaceId={workspace.id} author={{ ...author(), handle: handleOf(author()) }}
            createdAt={String(m.created_at)} editedAt={m.edited_at ? String(m.edited_at) : null}
            body={String(m.body)} mentions={lookup} canEdit={false} canDelete={false}
            onAuthorMenu={(event) => openUserMenu(event, Number(m.author_id))}
            headerExtra={<button class="icon-button" title="Open message" aria-label="Open message" onClick={open}>
              <Icon name="open-external" size={15} />
            </button>} />
        )),
      };
    });
  },
};
