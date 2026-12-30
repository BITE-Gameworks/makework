// What the shown code view does for the editor module, which it shares with the views that are kept hidden.
export function createShown<T>() {
  let current: T | null = null;
  return {
    current: () => current,
    // Returns how to take it back, which leaves alone what another view gave since.
    give(own: T) {
      current = own;
      return () => {
        if (current === own) current = null;
      };
    },
  };
}
