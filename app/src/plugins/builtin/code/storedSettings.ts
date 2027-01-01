// The code view's settings as kept. Apart from their page (settings.ts), so code without an interface can read them.
import { pluginSecret, pluginSetting, setPluginSetting } from "../../settings";

export const pluginId = "makework.code";

export const codeSetting = (key: string) => pluginSetting(pluginId, key);
export const setCodeSetting = (key: string, value: string | undefined) => setPluginSetting(pluginId, key, value);
export const codeSecret = (key: string) => pluginSecret(pluginId, key);
