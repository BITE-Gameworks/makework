import BareWindow from "./BareWindow";
import MainView from "./MainView";
import TabBar from "./TabBar";

// A view window: the same app showing the one tab it was popped out for, a channel or a private conversation. A
// conversation here goes through the main window (dm/windows.ts).
export default function PopoutShell() {
  return <BareWindow bar={<TabBar />}><MainView /></BareWindow>;
}
