// Types for electron/shareAudio.js, which the main process runs as plain JavaScript (only what tests use).

// The links (output port id, input port id) that put other apps' playback into the share's source, from `pw-dump`'s
// objects. `ownPids`: this app's process ids; `flatpakId`: its Flatpak app id when it runs in one.
export function linksToMake(objects: unknown[], options: { ownPids: ReadonlySet<number>; flatpakId: string | null }): [number, number][];
