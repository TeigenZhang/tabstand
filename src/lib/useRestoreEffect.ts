'use client'

import { useEffect, useLayoutEffect } from 'react'

// ============================================================
// The effect that puts a remembered choice back on mount.
//
// It has to land BEFORE paint: returning from a sheet remounts the
// list with default state, so restoring in a plain useEffect (which
// runs after paint) shows one frame of the unfiltered library and
// replays the card entrance animation. useLayoutEffect avoids that on
// the client; on the server it does nothing and React warns, so that
// side falls back to useEffect. Both take one hook slot, so the order
// stays identical across render and hydration.
// ============================================================

export const useRestoreEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect
