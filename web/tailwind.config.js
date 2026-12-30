// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/** Tailwind is additive utilities only. Preflight is OFF so the hand-written token CSS
 *  (styles/) stays authoritative for base styles. Colours are the variables in styles/tokens.css:
 *  never put raw hex in components. */
/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  corePlugins: { preflight: false },
  plugins: [],
};
