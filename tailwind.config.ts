import type { Config } from 'tailwindcss'
import plugin from 'tailwindcss/plugin'

const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {},
  },
  plugins: [
    // ============================================================
    // coarse: — finger-pointer only (iPad, phone)
    //
    // A mouse aims at a pixel; a finger lands as a ~44pt blob. A
    // control sized for the first is a coin toss under the second.
    // Rather than fatten every button everywhere, scope the growth
    // to devices whose primary pointer is coarse — an iPad with a
    // trackpad reports `fine` and keeps the compact desktop layout.
    //
    // Tailwind v4 ships `pointer-coarse`; on v3 we hang it ourselves.
    // ============================================================
    plugin(({ addVariant }) => {
      addVariant('coarse', '@media (pointer: coarse)')
    }),
  ],
}

export default config
