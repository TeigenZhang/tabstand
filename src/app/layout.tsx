import type { Metadata, Viewport } from 'next'
import { isGuest } from '@/lib/guest'
import NavProgress from '@/components/NavProgress'
import './globals.css'

export const metadata: Metadata = {
  title: 'Guitar Tabs · 吉他谱',
  description: '自托管吉他谱库 — 拼音搜索、连续滚动、踏板翻页',
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: '吉他谱',
  },
  icons: {
    apple: '/apple-touch-icon.png',
  },
  // The public instance serves scanned sheets someone else holds the
  // rights to. Sharing a link with a friend is one thing; being a
  // search result for those scans is another, and only the second one
  // is anybody's problem. Not a gate — just not an invitation.
  robots: isGuest() ? { index: false, follow: false } : undefined,
}

export const viewport: Viewport = {
  themeColor: '#0c0a09',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="zh-CN">
      <body className="min-h-screen antialiased">
        <NavProgress />
        {children}
      </body>
    </html>
  )
}
