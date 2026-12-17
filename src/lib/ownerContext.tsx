'use client'

import { createContext, useContext, useState, type ReactNode } from 'react'
import { useRestoreEffect } from '@/lib/useRestoreEffect'

// ============================================================
// 角色（owner）筛选的共享状态。SongList 与 MoodPick 都从这里读当前角色，
// 于是「随便弹」跟着角色走，列表筛选与推荐口径一致。
//
// 分角色是**偶发场景**：朋友来了才需要看别人的谱，其余 99% 的时间这台
// 机器只有主角色一个人在用。所以多角色展示默认**关闭** —— 关着的时候
// 这里对外只报一个角色（主角色），下游的 owners.length > 1 判断自动全部
// 落空：角色栏、「随便弹」的角色角标、看谱页的「（角色）」范围提示、导入
// 时的归属选择，一个都不会冒出来。开关是这一层的单一闸门，而不是每个组件
// 各自 if 一遍。
//
// 主角色 = owners[0]（scan 把默认角色排在最前）。打开多角色后，切换的
// 选择写进 localStorage，导航返回时恢复；关掉则立刻回到主角色并抹平那条
// 记录 —— 「关掉」就是「回到只有我一个人」，不留尾巴。
// ============================================================

const OWNER_KEY = 'tabstand:owner'
const ROLES_KEY = 'tabstand:roles' // '1' = 多角色展示打开着
const ALL = '__all__' // sentinel for 全部（owner === null）

interface OwnerContextValue {
  owner: string | null // null = 全部
  setOwner: (owner: string | null) => void
  owners: string[] // 对外的角色名单：关着时只有主角色
  primary: string | null // 主角色（默认视图）
  rolesOn: boolean // 多角色展示是否打开
  canUseRoles: boolean // 库里确实不止一个角色，才谈得上打开
  setRolesOn: (on: boolean) => void
}

const OwnerContext = createContext<OwnerContextValue | null>(null)

export function OwnerProvider({
  owners: allOwners,
  children,
}: {
  owners: string[]
  children: ReactNode
}) {
  const primary = allOwners[0] ?? null
  const canUseRoles = allOwners.length > 1

  // Initial values are the closed state — deterministic, so SSR and the
  // first client render match (no hydration mismatch). What was stored
  // goes in on mount, before paint — see useRestoreEffect.
  const [rolesOn, setRolesOnState] = useState(false)
  const [owner, setOwnerState] = useState<string | null>(primary)

  useRestoreEffect(() => {
    if (!canUseRoles) return
    let on = false
    let stored: string | null = null
    try {
      on = localStorage.getItem(ROLES_KEY) === '1'
      stored = localStorage.getItem(OWNER_KEY)
    } catch {
      return // private mode — stay closed, on the primary role
    }
    // 关着 → 存过的角色一概不认，永远是主角色
    if (!on) return
    setRolesOnState(true)
    if (stored === ALL) setOwnerState(null)
    else if (stored && allOwners.includes(stored)) setOwnerState(stored)
    // no stored (or a role that no longer exists) → keep the primary default
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const setOwner = (next: string | null) => {
    setOwnerState(next)
    try {
      localStorage.setItem(OWNER_KEY, next === null ? ALL : next)
    } catch {
      // private mode / quota — selection just won't persist across reloads
    }
  }

  const setRolesOn = (on: boolean) => {
    setRolesOnState(on)
    try {
      localStorage.setItem(ROLES_KEY, on ? '1' : '0')
    } catch {
      // same as above — the toggle still holds for this session
    }
    if (!on) setOwner(primary) // 关掉 = 回到主角色，存的选择也一并复位
  }

  return (
    <OwnerContext.Provider
      value={{
        // 关着时无论内部状态如何，对外都是主角色 —— 下游不需要再判断一次
        owner: rolesOn ? owner : primary,
        setOwner,
        owners: rolesOn ? allOwners : primary ? [primary] : [],
        primary,
        rolesOn,
        canUseRoles,
        setRolesOn,
      }}
    >
      {children}
    </OwnerContext.Provider>
  )
}

// Defensive fallback keeps a stray out-of-provider render from crashing —
// degrades to 全部 with no roles.
export function useOwner(): OwnerContextValue {
  return (
    useContext(OwnerContext) ?? {
      owner: null,
      setOwner: () => {},
      owners: [],
      primary: null,
      rolesOn: false,
      canUseRoles: false,
      setRolesOn: () => {},
    }
  )
}
