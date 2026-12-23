/**
 * Internal playback routing only. The visible server list is never
 * deleted or reordered; this decides which source the player session
 * starts with when the tapped server is PROVEN dead (health probe
 * fetched its playlist/segment bytes and failed, verified === false)
 * and another server is proven alive (verified === true). The tapped
 * server stays in the session list right after the working one, so
 * failover can still reach it. Unknown/unprobed servers keep the
 * exact tapped order.
 */
export function orderSessionSources(sources, pickedIndex) {
  const list = Array.isArray(sources) ? sources : [];
  const picked = list[pickedIndex];
  if (!picked) return [...list];
  if (picked.verified !== false) {
    return [picked, ...list.filter((_, i) => i !== pickedIndex)];
  }
  const altIndex = list.findIndex((s, i) => i !== pickedIndex && s && s.verified === true);
  if (altIndex < 0) {
    return [picked, ...list.filter((_, i) => i !== pickedIndex)];
  }
  const alt = list[altIndex];
  return [
    alt,
    picked,
    ...list.filter((_, i) => i !== pickedIndex && i !== altIndex),
  ];
}

export function sessionStartIndex(sources, pickedIndex) {
  const list = Array.isArray(sources) ? sources : [];
  const picked = list[pickedIndex];
  if (!picked || picked.verified !== false) return pickedIndex;
  const altIndex = list.findIndex((s, i) => i !== pickedIndex && s && s.verified === true);
  return altIndex >= 0 ? altIndex : pickedIndex;
}
