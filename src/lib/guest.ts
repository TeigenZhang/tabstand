// ============================================================
// 访客模式 — the read-only public instance.
//
// The local service (:6060) is the whole app on a trusted network:
// no login, because the network IS the boundary. Putting that on the
// public internet is not an option, so the public instance is a
// SECOND process running the SAME build with TABSTAND_GUEST=1 —
// read-only, and locked to one 角色 so a friend sees one shared
// collection instead of everyone's.
//
// The mode is a property of the process, not of the request. No
// header, cookie or Host-header sniff can talk the public instance
// into write mode, and no bug in host detection can hand it write
// access — there is no host detection. Unset (the local service)
// → every guard below is a no-op and nothing changes.
// ============================================================

export function isGuest(): boolean {
  return process.env.TABSTAND_GUEST === '1'
}

/** The 角色 the guest instance is locked to — null when unlocked. */
export function guestOwner(): string | null {
  if (!isGuest()) return null
  const owner = process.env.TABSTAND_GUEST_OWNER?.trim()
  return owner ? owner : null
}
