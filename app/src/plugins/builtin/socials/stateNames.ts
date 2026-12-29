import type { PostState } from "./model";

export const stateNames: Record<PostState, string> = {
  draft: "Draft", approval: "Needs approval", scheduled: "Scheduled", hand: "Post by hand", sending: "Sending", posted: "Posted", problem: "Needs a look",
};
