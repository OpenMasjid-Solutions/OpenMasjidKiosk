// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/** The panel's pages and the sections of its Settings: for the rail, for Settings, and for the search. */
import {
  Bell,
  CreditCard,
  Gauge,
  Landmark,
  Mail,
  Megaphone,
  MonitorSmartphone,
  Palette,
  Settings,
  ShieldCheck,
  TabletSmartphone,
  TrendingUp,
  type LucideIcon,
} from 'lucide-react';
import type { Tab } from './routes';

export const PAGES: { id: Tab; label: string; Icon: LucideIcon }[] = [
  { id: 'dashboard', label: 'Dashboard', Icon: Gauge },
  { id: 'kiosks', label: 'Kiosks', Icon: MonitorSmartphone },
  { id: 'appeals', label: 'Appeals', Icon: Megaphone },
  { id: 'donations', label: 'Donations', Icon: TrendingUp },
  { id: 'settings', label: 'Settings', Icon: Settings },
];

/** By the address each has always had, so "whatsapp" and "advanced" keep opening what they did.
 *  `inside` is what is on it, for somebody who searches for that. */
export const SETTINGS: { id: string; label: string; Icon: LucideIcon; sub: string; inside: string[] }[] = [
  { id: 'payments', label: 'Payments', Icon: CreditCard, sub: 'Where the money goes, and how your kiosks take it.', inside: ['Stripe account', 'Currency', 'Card reader location', 'Test mode'] },
  { id: 'masjid', label: 'Masjid details', Icon: Landmark, sub: 'Your name and address on receipts, and the clock this panel uses.', inside: ['Name', 'Address', 'Time zone', 'Clock', 'Hijri date'] },
  { id: 'kiosks', label: 'Kiosk settings', Icon: TabletSmartphone, sub: 'Shared by every appeal. Changes reach your kiosks within a few seconds.', inside: ['Bottom tagline', 'Appeal tab size', 'Ask for a name', 'Ask for an email', 'Screen brightness', 'Large donations', 'Fireworks'] },
  { id: 'whatsapp', label: 'Notifications', Icon: Bell, sub: 'Who hears about what, and how.', inside: ['Alerts', 'WhatsApp', 'Email'] },
  { id: 'email', label: 'Email receipts', Icon: Mail, sub: 'What a donor gets by email.', inside: [] },
  { id: 'appearance', label: 'Appearance', Icon: Palette, sub: 'How this panel looks.', inside: ['Theme', 'Dark mode', 'Light mode'] },
  { id: 'advanced', label: 'Account & platform', Icon: ShieldCheck, sub: 'How this kiosk connects to OpenMasjidOS.', inside: ['Version', 'Signed in as', 'License'] },
];
