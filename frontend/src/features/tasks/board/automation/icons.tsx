/**
 * Значки кнопок автоматизации — небольшой набор, как в Trello. Имя хранится
 * строкой (kebab-case lucide: шаблон HTQ и «Рекомендации» ставят `arrow-right`,
 * `hammer`, `circle-check`, `user-plus`, `list-checks`, `check`). Весь lucide
 * сюда не тянем: кнопки рисуются на доске и в окне карточки, и полный набор
 * раздул бы их чанк. Незнакомое имя рисуется молнией.
 */
import {
  Archive, ArrowRight, Bell, Bolt, Calendar, CalendarClock, Check, CircleCheck, CircleX, Clock,
  Copy, Eye, Flag, Hammer, Inbox, ListChecks, MessageSquare, Pause, Play, Rocket, RotateCcw, Send,
  Sparkles, Star, Tag, ThumbsUp, Trash2, UserPlus, Wrench, Zap,
  type LucideIcon,
} from 'lucide-react';

export const AUTOMATION_ICONS: Record<string, LucideIcon> = {
  zap: Zap,
  'arrow-right': ArrowRight,
  'circle-check': CircleCheck,
  check: Check,
  hammer: Hammer,
  wrench: Wrench,
  'user-plus': UserPlus,
  'list-checks': ListChecks,
  play: Play,
  pause: Pause,
  flag: Flag,
  star: Star,
  bell: Bell,
  tag: Tag,
  clock: Clock,
  calendar: Calendar,
  'calendar-clock': CalendarClock,
  send: Send,
  'message-square': MessageSquare,
  eye: Eye,
  'thumbs-up': ThumbsUp,
  rocket: Rocket,
  sparkles: Sparkles,
  bolt: Bolt,
  'rotate-ccw': RotateCcw,
  copy: Copy,
  inbox: Inbox,
  archive: Archive,
  'circle-x': CircleX,
  'trash-2': Trash2,
};

export function AutomationIcon({ name, className }: { name: string | null | undefined; className?: string }) {
  const Icon = (name && AUTOMATION_ICONS[name]) || Zap;
  return <Icon className={className ?? 'h-4 w-4'} aria-hidden />;
}
